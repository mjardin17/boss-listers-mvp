"use strict";
// scripts/test-buddy-scan-action.js
// Buddy round-2 Step 2, group 3: scan & act —
//   /api/omni-lister/ingest-url -> omni_ingest_url   (read-only URL ingest, SSRF-guarded)
//   /api/omni-lister/save       -> omni_save_product (Confirm card; shared lib/omniSave.js)
//   /api/post-everything        -> post_everything_preview (dry run) + propose_post_everything (Confirm card)
//   /api/storefronts/action     -> propose_storefront_action (Confirm card; owner only)
// Live posting/saving never happens without a Confirm card; the Base Set 2
// Charizard 4/130 is refused at every entry point. All network/provider calls
// are stubbed. Nothing is saved, stored, published or posted.

process.env.DATA_DIR = require("node:fs").mkdtempSync(require("node:path").join(require("node:os").tmpdir(), "bl-buddy-scan-action-"));
delete process.env.OPENAI_API_KEY;
delete process.env.ANTHROPIC_API_KEY;
delete process.env.OPENROUTER_API_KEY;

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { loadTsModule } = require("./helpers/load-ts");
const tools = loadTsModule("lib/buddy/tools.ts");

const depsBase = { listProducts: async () => [], listOrders: async () => [] };
const CHARIZARD = { title: "Pokemon Base Set 2 Charizard 4/130" };
const PNG_DATA_URL = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

// ---------- omni_ingest_url ----------

test("omni_ingest_url: validates the URL before any network call", async () => {
  let calls = 0;
  const deps = { ...depsBase, omniIngestUrl: async () => { calls += 1; return { ok: true, product: {} }; } };
  for (const args of [{}, { url: "" }, { url: "x".repeat(2049) }]) {
    const r = await tools.runTool("omni_ingest_url", args, deps);
    assert.match(r.result.error, /URL/i);
  }
  assert.equal(calls, 0);
});

test("omni_ingest_url: limited budget is reported, never spent; secrets refused", async () => {
  const limited = await tools.runTool("omni_ingest_url", { url: "https://shop.example.com/item/1" }, { ...depsBase, omniIngestUrl: async () => ({ limited: true, error: "Customer usage limit reached. Please try again later." }) });
  assert.equal(limited.result.available, false);
  const secret = await tools.runTool("omni_ingest_url", { url: "https://shop.example.com/item/1", apiKey: "sk-secret" }, depsBase);
  assert.ok(secret.result.error);
});

test("omni_ingest_url: happy path returns the page's real data with a nothing-stored note", async () => {
  const deps = { ...depsBase, omniIngestUrl: async () => ({ ok: true, product: { title: "Nike Hoodie", price: 42, source_url: "https://shop.example.com/item/1" }, reviews: { rating: 4.5 } }) };
  const r = await tools.runTool("omni_ingest_url", { url: "https://shop.example.com/item/1" }, deps);
  assert.equal(r.result.ok, true);
  assert.equal(r.result.product.price, 42);
  assert.equal(r.result.reviews.rating, 4.5);
  assert.match(r.result.note, /nothing/i);
  assert.equal(r.action, undefined, "ingest never creates a Confirm card");
});

// ---------- omni_save_product (propose only — nothing writes until Confirm) ----------

test("omni_save_product: requires a title; bad price and bad sku refused", async () => {
  for (const [args, re] of [
    [{}, /title/i],
    [{ title: "Hoodie", price: -1 }, /price/i],
    [{ title: "Hoodie", price: "abc" }, /price/i],
    [{ title: "Hoodie", sku: "bad sku!" }, /sku/i],
  ]) {
    const r = await tools.runTool("omni_save_product", args, depsBase);
    assert.match(r.result.error, re);
  }
});

test("omni_save_product: Base Set 2 Charizard 4/130 is refused everywhere", async () => {
  const r = await tools.runTool("omni_save_product", CHARIZARD, depsBase);
  assert.match(r.result.error, /can't be listed/i);
  assert.equal(r.action, undefined);
});

test("omni_save_product: proposes a Confirm card with prior-row transparency, writes nothing itself", async () => {
  const r = await tools.runTool("omni_save_product", { title: "Nike Hoodie Black L", price: 32, sku: "BL-100", quantity_available: 2 }, depsBase);
  assert.equal(r.action.type, "omni_save_product");
  assert.equal(r.action.product.price, 32);
  assert.match(r.action.summary, /BL-100/);
  assert.match(r.action.summary, /previous values are kept/i);
  assert.match(r.result.note, /Nothing is in inventory until he confirms/i);
});

// ---------- post_everything (dry-run preview + live propose) ----------

test("post_everything_preview: rejects unknown marketplace ids before any call", async () => {
  let calls = 0;
  const deps = { ...depsBase, postEverythingPreview: async () => { calls += 1; return {}; } };
  const r = await tools.runTool("post_everything_preview", { productInfo: { title: "Hoodie" }, marketplaces: ["myshop"] }, deps);
  assert.match(r.result.error, /Not supported/i);
  assert.equal(calls, 0);
});

test("post_everything_preview: dry run reports every marketplace skipped, nothing charged", async () => {
  const deps = { ...depsBase, postEverythingPreview: async () => ({ success: false, dryRun: true, sku: "BL-1", results: [{ name: "ebay", status: "skipped", error: "dry run" }] }) };
  const r = await tools.runTool("post_everything_preview", { productInfo: { title: "Nike Hoodie", price: 10 }, marketplaces: ["ebay"] }, deps);
  assert.equal(r.action, undefined, "a dry run never creates a Confirm card");
  assert.equal(r.result.dryRun, true);
  assert.match(r.result.note, /nothing was posted/i);
  const limited = await tools.runTool("post_everything_preview", { productInfo: { title: "Nike Hoodie" }, marketplaces: ["ebay"] }, { ...depsBase, postEverythingPreview: async () => ({ limited: true, error: "Customer usage limit reached. Please try again later." }) });
  assert.equal(limited.result.available, false);
});

test("post_everything_preview / propose_post_everything: blocked items refused", async () => {
  for (const tool of ["post_everything_preview", "propose_post_everything"]) {
    const r = await tools.runTool(tool, { productInfo: CHARIZARD, marketplaces: ["ebay"] }, depsBase);
    assert.match(r.result.error, /can't be listed/i);
  }
});

test("propose_post_everything: only a Confirm card can carry a live post; photo passthrough", async () => {
  const r = await tools.runTool("propose_post_everything", { productInfo: { title: "Nike Hoodie", price: 10 }, marketplaces: ["ebay", "etsy", "ebay"], photoDataUrl: PNG_DATA_URL }, depsBase);
  assert.equal(r.action.type, "post_everything_live");
  assert.deepEqual(r.action.marketplaces, ["ebay", "etsy"], "duplicates removed");
  assert.equal(r.action.photoDataUrl, PNG_DATA_URL);
  assert.match(r.action.summary, /live/i);
  assert.ok(!/PUBLISH_LIVE/.test(r.action.summary), "the confirm phrase never rides in chat text");
  const badPhoto = await tools.runTool("propose_post_everything", { productInfo: { title: "Hoodie" }, marketplaces: ["ebay"], photo: "not-a-data-url" }, depsBase);
  assert.match(badPhoto.result.error, /photo/i);
});

// ---------- propose_storefront_action ----------

test("propose_storefront_action: only publish|end and a numeric offer id", async () => {
  assert.match((await tools.runTool("propose_storefront_action", { action: "delete", offerId: "123456" }, depsBase)).result.error, /publish|end/i);
  assert.match((await tools.runTool("propose_storefront_action", { action: "publish", offerId: "abc" }, depsBase)).result.error, /offer/i);
  const pub = await tools.runTool("propose_storefront_action", { action: "publish", offerId: "1234567890" }, depsBase);
  assert.equal(pub.action.type, "storefront_offer_action");
  assert.equal(pub.action.action, "publish");
  assert.match(pub.action.summary, /PUBLISH/);
  const end = await tools.runTool("propose_storefront_action", { action: "end", offerId: "1234567890" }, depsBase);
  assert.match(end.action.summary, /END/);
  assert.match(end.result.note, /Owner only/i);
  assert.equal(end.result.action, undefined, "nothing runs in chat — Confirm card only");
});

// ---------- static contracts (the confirm door, not chat) ----------

test("confirm.ts: live posting and eBay changes run only inside the confirmed handlers, never from chat fields", () => {
  const src = fs.readFileSync(path.join(process.cwd(), "pages/api/buddy/confirm.ts"), "utf8");
  assert.ok(src.includes('action?.type === "post_everything_live"'), "post_everything_live handler missing");
  assert.ok(src.includes("live: true"), "live posting must be forced server-side");
  assert.ok(!src.includes("live: action"), "live flag must never come from the request body");
  assert.ok(src.includes('action?.type === "omni_save_product"'), "omni_save_product handler missing");
  assert.ok(src.includes("out.json?.previous"), "save must return the previous row for recoverability");
  assert.ok(src.includes('action?.type === "storefront_offer_action"'), "storefront handler missing");
  assert.ok(src.includes("confirm: PHRASES[offerAction]"), "the eBay phrase must be supplied server-side, never from chat");
});

test("runPostEverything: dry-run path never hosts a photo or writes inventory (plan guards)", () => {
  const src = fs.readFileSync(path.join(process.cwd(), "lib/postEverything.js"), "utf8");
  assert.ok(src.includes("assertTrialAvailable"), "trial gate must run before any work");
  assert.ok(src.includes("planPostEverything"), "dry-run plan must decide hostPhoto/writeInventory");
  assert.ok(/live \? \"publish\" : \"draft\"/.test(src), "kind follows liveness");
});

test("omniSave: previous row is always selected before the upsert (Undo recovery)", () => {
  const src = fs.readFileSync(path.join(process.cwd(), "lib/omniSave.js"), "utf8");
  const selectAt = src.indexOf('.select("sku,title,description');
  const upsertAt = src.indexOf(".upsert(");
  assert.ok(selectAt > -1 && upsertAt > -1 && selectAt < upsertAt, "previous row must be read before the upsert");
});

"use strict";
// scripts/test-buddy-manual-inventory.js
// Buddy round-2 Step 2, group 4:
//   /api/channels/manual-package -> manual_listing_package (read-only copy-paste packages)
//   /api/channels/manual-status  -> propose_manual_status  (Confirm card; tracking row only)
//   /api/intake/run              -> propose_intake_run     (Confirm card; drafts forward only)
//   /api/inventory (POST)        -> propose_inventory_save (Confirm card; unpublished draft)
// Nothing is saved, posted or published outside an approved Confirm card.
// All network/Supabase calls are stubbed; the Base Set 2 Charizard 4/130 refused.

process.env.DATA_DIR = require("node:fs").mkdtempSync(require("node:path").join(require("node:os").tmpdir(), "bl-buddy-manual-inv-"));

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { loadTsModule } = require("./helpers/load-ts");
const tools = loadTsModule("lib/buddy/tools.ts");

const depsBase = { listProducts: async () => [], listOrders: async () => [] };
const CHARIZARD = { sku: "BL-CHAR", title: "Pokemon Base Set 2 Charizard 4/130", price: 500 };

// ---------- manual_listing_package ----------

test("manual_listing_package: unknown platform refused with the supported list; empty product refused", async () => {
  const deps = { ...depsBase, manualListingPackage: async () => ({ ok: true, packages: [] }) };
  const bad = await tools.runTool("manual_listing_package", { product: { title: "Hoodie", price: 10 }, platforms: ["myshop"] }, deps);
  assert.match(bad.result.error, /Not a manual channel/);
  assert.match(bad.result.error, /facebook/);
  const empty = await tools.runTool("manual_listing_package", {}, deps);
  assert.match(empty.result.error, /sku|product/i);
});

test("manual_listing_package: saved sku is resolved through the inventory list", async () => {
  const deps = {
    ...depsBase,
    listProducts: async () => [{ sku: "BL-9", title: "Nike Hoodie", price: 40 }],
    manualListingPackage: async ({ product, platforms }) => ({ ok: true, packages: (platforms || ["facebook"]).map((p) => ({ platform: p, sku: product.sku, fields: { title: product.title, price: "40.00" } })) }),
  };
  const r = await tools.runTool("manual_listing_package", { sku: "BL-9", platforms: ["facebook", "mercari"] }, deps);
  assert.equal(r.result.ok, true);
  assert.equal(r.result.packages.length, 2);
  assert.equal(r.result.packages[0].sku, "BL-9");
  assert.match(r.result.note, /nothing was posted/i);
  assert.equal(r.action, undefined, "building copy-paste packages never creates a Confirm card");
  const missing = await tools.runTool("manual_listing_package", { sku: "BL-404" }, deps);
  assert.match(missing.result.error, /No saved item/);
});

test("manual_listing_package: builder errors (blocked item) surface without posting", async () => {
  const deps = { ...depsBase, manualListingPackage: async () => ({ ok: false, error: "This item can't be listed or posted from Boss Listers." }) };
  const r = await tools.runTool("manual_listing_package", { product: CHARIZARD }, deps);
  assert.match(r.result.error, /can't be listed/i);
});

// ---------- propose_manual_status ----------

test("propose_manual_status: full validation — sku, marketplace, status, listingUrl", async () => {
  for (const [args, re] of [
    [{ sku: "bad sku!", marketplace: "facebook", status: "posted" }, /sku/i],
    [{ sku: "BL-1", marketplace: "myshop", status: "posted" }, /manual channel/i],
    [{ sku: "BL-1", marketplace: "facebook", status: "lost" }, /status/i],
    [{ sku: "BL-1", marketplace: "facebook", status: "posted", listingUrl: "ftp://x" }, /listingUrl/i],
  ]) {
    const r = await tools.runTool("propose_manual_status", args, depsBase);
    assert.match(r.result.error, re);
    assert.equal(r.action, undefined);
  }
});

test("propose_manual_status: Confirm card only; tracking-row-only summary", async () => {
  const r = await tools.runTool("propose_manual_status", { sku: "BL-1", marketplace: "mercari", status: "sold", listingUrl: "https://mercari.com/item/1", notes: "shipped 12/26" }, depsBase);
  assert.equal(r.action.type, "manual_status_mark");
  assert.equal(r.action.status, "sold");
  assert.match(r.action.summary, /Only the manual-listing tracking row changes/i);
  assert.match(r.result.note, /marketplace_listings/i);
});

// ---------- propose_intake_run ----------

test("propose_intake_run: only a Confirm card can kick the pipeline; drafts-only summary", async () => {
  const r = await tools.runTool("propose_intake_run", {}, depsBase);
  assert.equal(r.action.type, "intake_run");
  assert.match(r.action.summary, /nothing goes live/i);
  assert.match(r.action.summary, /paid only when the Lounge allows/i);
});

// ---------- propose_inventory_save ----------

test("propose_inventory_save: sku/title/price required and charset-checked", async () => {
  for (const [args, re] of [
    [{ title: "Hoodie", price: 10 }, /sku/i],
    [{ sku: "bad sku!", title: "Hoodie", price: 10 }, /sku/i],
    [{ sku: "BL-1", price: 10 }, /title/i],
    [{ sku: "BL-1", title: "Hoodie" }, /price/i],
    [{ sku: "BL-1", title: "Hoodie", price: -5 }, /price/i],
  ]) {
    const r = await tools.runTool("propose_inventory_save", args, depsBase);
    assert.match(r.result.error, re);
  }
});

test("propose_inventory_save: Base Set 2 Charizard 4/130 refused", async () => {
  const r = await tools.runTool("propose_inventory_save", CHARIZARD, depsBase);
  assert.match(r.result.error, /can't be listed/i);
  assert.equal(r.action, undefined);
});

test("propose_inventory_save: Confirm card with UNPUBLISHED summary; unparseable quantity refused", async () => {
  const r = await tools.runTool("propose_inventory_save", { sku: "BL-77", title: "Nike Hoodie Black L", price: 32, quantity: 2 }, depsBase);
  assert.equal(r.action.type, "inventory_save");
  assert.match(r.action.summary, /UNPUBLISHED/i);
  assert.match(r.action.summary, /BL-77/);
  const badQty = await tools.runTool("propose_inventory_save", { sku: "BL-78", title: "Hoodie", price: 10, quantity: "lots" }, depsBase);
  assert.match(badQty.result.error, /quantity/i);
});

// ---------- static contracts (confirm door, not chat) ----------

test("confirm.ts: inventory_save/manual_status_mark re-check prior row for undo and force unpublished", () => {
  const src = fs.readFileSync(path.join(process.cwd(), "pages/api/buddy/confirm.ts"), "utf8");
  for (const t of ["manual_status_mark", "intake_run", "inventory_save"]) {
    assert.ok(src.includes(`action?.type === "${t}"`), `missing handler ${t}`);
  }
  assert.ok(src.includes("listInventory(session.tenantId)"), "previous inventory row must be read before replacing");
  assert.ok(src.includes("assertListable"), "blocked-item guard must run on the confirm path");
  assert.ok(src.includes('assertTrialAvailable(session, "draft")'), "inventory save must be trial-gated");
  assert.ok(src.includes('published: false'), "inventory save must always be unpublished");
  assert.ok(src.includes('"intake-run", { max: 30 }'), "intake_run shares the page's intake-run budget");
});

test("manual package builder: shared by route and Buddy dep (one source of truth)", () => {
  const route = fs.readFileSync(path.join(process.cwd(), "pages/api/channels/manual-package.js"), "utf8");
  assert.match(route, /require\("\.\.\/\.\.\/\.\.\/lib\/channels\/manualPackage"\)/);
});

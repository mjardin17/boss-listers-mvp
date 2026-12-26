"use strict";
// scripts/test-buddy-photo-intelligence.js
// Buddy round-2 Step 2, group 1: the photo-intelligence quad —
//   /api/buddy/photo                 -> photo_listing_draft
//   /api/buddy/variation             -> variation_photos_preview
//   /api/inventory/analyze-product-image -> analyze_product_photo
//   /api/extract-from-photo          -> extract_product_from_photo
// Anthropic/network is stubbed everywhere; the Photo Studio, Lounge, listings
// and the Base Set 2 Charizard 4/130 are never touched. Nothing is saved or
// posted from these paths, by design.

process.env.DATA_DIR = require("node:fs").mkdtempSync(require("node:path").join(require("node:os").tmpdir(), "bl-buddy-photo-intel-"));
process.env.SUPABASE_URL = process.env.SUPABASE_URL || "";
process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "";

const test = require("node:test");
const assert = require("node:assert/strict");
const { loadTsModule } = require("./helpers/load-ts");
const tools = loadTsModule("lib/buddy/tools.ts");

const { analyzeProductImage } = require("../lib/productImageAnalysis");
const { extractProductFromPhoto } = require("../lib/photoProductExtract");
const { variationFreeOptions } = require("../lib/buddy/variation");

const depsBase = { listProducts: async () => [], listOrders: async () => [] };

const TEXT_BLOCK = (text) => ({ type: "text", text });
const anthropicStub = (replies) => {
  const calls = [];
  const client = {
    messages: {
      create: async (req) => {
        calls.push(req);
        const text = replies[Math.min(calls.length - 1, replies.length - 1)];
        return { content: [TEXT_BLOCK(text)], stop_reason: "end_turn" };
      },
    },
  };
  return { client, calls };
};
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
const B64 = PNG.toString("base64");

// ---------- analyze_product_photo lib (the same code the page route calls) ----------

test("productImageAnalysis: high-confidence answer returns fields with no web lookup and no invented extras", async () => {
  const product = { title: "Nike Hoodie Black L", identified_as: "Nike hoodie, black, size L", confidence: "high", condition: "Used", brand: "Nike" };
  const { client, calls } = anthropicStub([JSON.stringify(product)]);
  const out = await analyzeProductImage({
    imageBase64: B64,
    imageMediaType: "image/png",
    client,
    lookups: { soldPrices: async () => [{ price: 19 }], ebayListedPrices: async () => [{ price: 25 }], googleSearch: async () => null, searchItem: async () => [] },
  });
  assert.equal(out.ok, true);
  assert.equal(out.product.title, "Nike Hoodie Black L");
  assert.equal(out.lookedUp, false);
  assert.equal(calls.length, 1, "no web lookup when confidence is high");
});

test("productImageAnalysis: low-confidence answer triggers one web lookup and a correction pass", async () => {
  const first = { title: "Generic hoodie", identified_as: "dark hoodie", confidence: "low" };
  const second = { title: "Nike Hoodie Black L", confidence: "high", brand: "Nike" };
  const { client, calls } = anthropicStub([JSON.stringify(first), JSON.stringify(second)]);
  const out = await analyzeProductImage({
    imageBase64: B64,
    imageMediaType: "image/png",
    client,
    lookups: {
      soldPrices: async () => [{ price: 19 }],
      ebayListedPrices: async () => [{ price: 25 }],
      googleSearch: async () => ({ summary: "Nike hoodie black size L sold $19-$25", sources: [{ url: "https://example.test/1" }] }),
      searchItem: async () => [{ title: "Nike Hoodie", url: "https://example.test/2", text: "Hoodie" }],
    },
  });
  assert.equal(out.ok, true);
  assert.equal(out.lookedUp, true);
  assert.equal(calls.length, 2);
  assert.match(calls[1].messages[0].content[1].text, /Web search results/);
  assert.equal(out.product.title, "Nike Hoodie Black L");
});

test("productImageAnalysis: rejects a bad media type before any AI call, and a garbage model answer with 502", async () => {
  await assert.rejects(() => analyzeProductImage({ imageBase64: B64, imageMediaType: "image/tiff", client: anthropicStub(["{}"]).client }), /imageMediaType/);
  await assert.rejects(() => analyzeProductImage({ imageBase64: B64, imageMediaType: "image/png", client: anthropicStub(["not json at all"]).client }), /Could not read product data/);
});

// ---------- extract_product_from_photo lib (the same code the app route calls) ----------

test("photoProductExtract: valid Claude JSON becomes a validated ProductInfo", async () => {
  const product = { title: "Hot Wheels 67 Camaro", description: "Loose 1:64 diecast.", category: "diecast", condition: "good", price: 8.5, keyFeatures: ["redline"], tags: ["diecast", "camaro"] };
  const { client } = anthropicStub(["prefix\n" + JSON.stringify(product) + "\nsuffix"]);
  const info = await extractProductFromPhoto({ base64: B64, mimeType: "image/png", client });
  assert.equal(info.title, "Hot Wheels 67 Camaro");
  assert.equal(info.price, 8.5);
  assert.deepEqual(info.keyFeatures, ["redline"]);
  assert.match(info.id, /^product-/);
});

test("photoProductExtract: schema failure and no-text answers throw instead of inventing fields", async () => {
  const missing = { title: "X" }; // description/category/condition/price/features/tags all missing
  await assert.rejects(() => extractProductFromPhoto({ base64: B64, mimeType: "image/png", client: anthropicStub([JSON.stringify(missing)]).client }));
  await assert.rejects(() => extractProductFromPhoto({ base64: B64, mimeType: "image/png", client: { messages: { create: async () => ({ content: [] }) } } }), /No text response/);
  await assert.rejects(() => extractProductFromPhoto({ base64: B64, mimeType: "image/png", client: anthropicStub(["no braces here"]).client }), /Could not parse/);
});

// ---------- Buddy tool behavior (deps injected; nothing paid, nothing posted) ----------

test("photo_listing_draft: tool returns the draft preview without a Confirm card and never says it saved anything", async () => {
  let captured = null;
  const deps = {
    ...depsBase,
    analyzeListingPhoto: async (input) => {
      captured = input;
      return { ok: true, kind: "item", title: "Nike Hoodie Black L", fields: { brand: "Nike" }, draft: { title: "Nike Hoodie Black L" }, listing: { price: 24.5, reason: "3 sold comps, median $22.00." } };
    },
  };
  const r = await tools.runTool("photo_listing_draft", { imageBase64: B64, imageMediaType: "image/png", cost: 6 }, deps);
  assert.equal(captured.cost, 6);
  assert.equal(r.action, undefined, "analysis is read-only — no Confirm card until Josh approves in chat");
  assert.equal(r.result.ok, true);
  assert.match(r.result.note, /nothing was saved or posted/i);
  assert.doesNotMatch(JSON.stringify(r), /Charizard 4\/130/i);
});

test("photo_listing_draft: wrong media type and missing photo are refused before any AI call", async () => {
  let calls = 0;
  const deps = { ...depsBase, analyzeListingPhoto: async () => { calls += 1; return { ok: true }; } };
  const bad = await tools.runTool("photo_listing_draft", { imageBase64: B64, imageMediaType: "image/tiff" }, deps);
  assert.match(bad.result.error, /imageMediaType/);
  const missing = await tools.runTool("photo_listing_draft", { imageMediaType: "image/png" }, deps);
  assert.match(missing.result.error, /imageBase64/);
  assert.equal(calls, 0);
});

test("photo_listing_draft: secrets in args are refused like every other tool", async () => {
  const r = await tools.runTool("photo_listing_draft", { imageBase64: B64, imageMediaType: "image/png", refreshToken: "secret-value" }, depsBase);
  assert.ok(r.result.error);
  assert.match(JSON.stringify(r), /never reads, types, or stores/i);
});

test("variation_photos_preview: suggest proxies to the analysis dep and stays a preview; invalid action refused", async () => {
  let captured = null;
  const deps = {
    ...depsBase,
    analyzeVariationPhotos: async (input) => {
      captured = input;
      return { ok: true, draft: { title: "Blue Jeans Lot", options: [{ name: "Blue / M" }, { name: "Black / L" }] }, reply: "grouped" };
    },
  };
  const good = await tools.runTool(
    "variation_photos_preview",
    { action: "suggest", photos: [{ imageBase64: B64, mediaType: "image/png", index: 0 }, { imageBase64: B64, mediaType: "image/png", index: 1 }] },
    deps,
  );
  assert.equal(good.action, undefined, "variation previews never create a Confirm card and never post");
  assert.equal(good.result.ok, true);
  assert.equal(captured.photos.length, 2);
  assert.match(good.result.note, /preview only/i);
  const bad = await tools.runTool("variation_photos_preview", { action: "post" }, deps);
  assert.match(bad.result.error, /analyze_chunk|suggest|group|edit/);
});

test("variation_photos_preview: variation posting is not offered and paid models stay held", async () => {
  const opts = variationFreeOptions();
  assert.equal(opts.allowPaid, false);
  assert.equal(typeof opts.hold, "function");
  assert.match(String(opts.hold("openai")), /Paid/);
  assert.equal(opts.hold("groq"), null);
  let captured = null;
  const deps = { ...depsBase, analyzeVariationPhotos: async (input) => { captured = input; return { ok: true, reply: "grouped" }; } };
  const r = await tools.runTool("variation_photos_preview", { action: "edit", draft: { title: "Tee", options: [{ name: "A" }] }, instruction: "rename option 1 to Red" }, deps);
  assert.equal(r.result.ok, true);
  assert.equal(captured.action, "edit");
  assert.equal(captured.instruction, "rename option 1 to Red");
});

test("analyze_product_photo: reports a spent ai-analyze budget instead of spending again", async () => {
  const deps = { ...depsBase, analyzeProductPhoto: async () => ({ limited: true, error: "Customer usage limit reached. Please try again later." }) };
  const r = await tools.runTool("analyze_product_photo", { imageBase64: B64, imageMediaType: "image/png" }, deps);
  assert.equal(r.result.available, false);
  assert.match(r.result.error, /usage limit/i);
});

test("analyze_product_photo: when paid buddies are held, Buddy says so instead of spending", async () => {
  const deps = { ...depsBase, analyzeProductPhoto: async () => ({ unavailable: true, error: "Paid AI is held in Buddy." }) };
  const r = await tools.runTool("analyze_product_photo", { imageBase64: B64, imageMediaType: "image/png" }, deps);
  assert.equal(r.result.available, false);
  assert.match(r.result.error, /Paid AI is held/);
});

test("extract_product_from_photo: happy path returns ProductInfo; held paid buddies return unavailable", async () => {
  const product = { title: "Hot Wheels", description: "Loose.", category: "diecast", condition: "good", price: 8.5, keyFeatures: [], tags: [] };
  const deps = { ...depsBase, extractProductFromPhoto: async () => ({ ok: true, data: product }) };
  const r = await tools.runTool("extract_product_from_photo", { imageBase64: B64, imageMediaType: "image/png" }, deps);
  assert.equal(r.action, undefined, "extraction is read-only — no Confirm card");
  assert.equal(r.result.ok, true);
  assert.equal(r.result.data.title, "Hot Wheels");
  const held = { ...depsBase, extractProductFromPhoto: async () => ({ unavailable: true, error: "Paid AI is held in Buddy." }) };
  const blocked = await tools.runTool("extract_product_from_photo", { imageBase64: B64, imageMediaType: "image/png" }, held);
  assert.equal(blocked.result.available, false);
});

test("extract_product_from_photo: refuses secrets and bad input before the dep is called", async () => {
  let calls = 0;
  const deps = { ...depsBase, extractProductFromPhoto: async () => { calls += 1; return { ok: true }; } };
  const secret = await tools.runTool("extract_product_from_photo", { imageBase64: B64, imageMediaType: "image/png", password: "hunter2" }, deps);
  assert.ok(secret.result.error);
  const missing = await tools.runTool("extract_product_from_photo", { imageMediaType: "image/png" }, deps);
  assert.match(missing.result.error, /imageBase64/i);
  assert.equal(calls, 0);
});

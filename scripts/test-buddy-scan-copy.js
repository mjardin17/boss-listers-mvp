"use strict";
// scripts/test-buddy-scan-copy.js
// Buddy round-2 Step 2, group 2: the scan & copy quad —
//   /api/omni-lister/analyze     -> omni_analyze   (free-first universal analyzer)
//   /api/omni-lister/copywrite   -> omni_copywrite (AIDA copy + 5-scene commercial mission)
//   /api/analyze + /api/scan     -> reseller_scan  (shared dryRun reseller pipeline)
// No AI calls and no network: providers are stubbed. Nothing is saved, stored,
// published or posted; the Base Set 2 Charizard 4/130 is never touched.

process.env.DATA_DIR = require("node:fs").mkdtempSync(require("node:path").join(require("node:os").tmpdir(), "bl-buddy-scan-copy-"));
delete process.env.OPENAI_API_KEY;
delete process.env.ANTHROPIC_API_KEY;
delete process.env.OPENROUTER_API_KEY;

const test = require("node:test");
const assert = require("node:assert/strict");
const { loadTsModule } = require("./helpers/load-ts");
const tools = loadTsModule("lib/buddy/tools.ts");

const { omniAnalyze } = require("../lib/omniAnalyze");

const depsBase = { listProducts: async () => [], listOrders: async () => [] };
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4, 5, 6]);
const B64 = PNG.toString("base64");

// ---------- omniAnalyze lib (the same code the Omni-Lister page route calls) ----------

test("omniAnalyze: no providers configured yields a clear 503, never an invented product", async () => {
  await assert.rejects(
    () => omniAnalyze({ type: "text", query: "Nike hoodie black large", ollamaImpl: { probeOllama: async () => ({ reachable: false }) } }),
    (e) => e.status === 503 && /not configured/i.test(e.message),
  );
});

test("omniAnalyze: local Ollama wins when reachable and returns parsed structured JSON", async () => {
  const product = { title: "Nike Hoodie Black L", brand: "Nike", price: 32 };
  const out = await omniAnalyze({
    type: "text",
    query: "Nike hoodie black large",
    ollamaImpl: {
      probeOllama: async () => ({ reachable: true, models: [{ name: "qwen2.5vl:3b" }] }),
      pickOllamaModel: () => "qwen2.5vl:3b",
      chatOllama: async () => JSON.stringify(product),
    },
  });
  assert.equal(out.ok, true);
  assert.equal(out.product.title, "Nike Hoodie Black L");
  assert.equal(out.model, "qwen2.5vl:3b");
});

test("omniAnalyze: image without base64 and text without query are rejected before any provider", async () => {
  await assert.rejects(() => omniAnalyze({ type: "image" }), (e) => e.status === 400);
  await assert.rejects(() => omniAnalyze({ type: "text" }), (e) => e.status === 400);
});

// ---------- Buddy tools (deps injected — no network) ----------

test("omni_analyze: tool maps a spent ai-analyze budget to available:false instead of spending", async () => {
  const deps = { ...depsBase, omniAnalyze: async () => ({ limited: true, error: "Customer usage limit reached. Please try again later." }) };
  const r = await tools.runTool("omni_analyze", { type: "text", query: "Nike hoodie" }, deps);
  assert.equal(r.result.available, false);
  assert.match(r.result.error, /usage limit/i);
});

test("omni_analyze: happy path says nothing was saved, stored or posted; secrets refused", async () => {
  const deps = { ...depsBase, omniAnalyze: async () => ({ ok: true, product: { title: "Nike Hoodie" }, source: "text_lookup", model: "qwen2.5vl:3b" }) };
  const r = await tools.runTool("omni_analyze", { type: "text", query: "Nike hoodie" }, deps);
  assert.equal(r.action, undefined, "analysis is read-only — no Confirm card");
  assert.match(r.result.note, /nothing was saved, stored or posted/i);
  const secret = await tools.runTool("omni_analyze", { type: "text", query: "Nike hoodie", apiKey: "sk-secret-value" }, deps);
  assert.ok(secret.result.error);
});

test("omni_analyze: bad type is refused before the dep runs", async () => {
  let calls = 0;
  const deps = { ...depsBase, omniAnalyze: async () => { calls += 1; return { ok: true }; } };
  const r = await tools.runTool("omni_analyze", { type: "video" }, deps);
  assert.match(r.result.error, /image.*text/);
  assert.equal(calls, 0);
});

test("omni_copywrite: tool returns the brief + commercial mission with a no-posts note", async () => {
  const deps = {
    ...depsBase,
    omniCopywrite: async () => ({ ok: true, brief: { hook: "Meet your new favorite hoodie" }, mission: { scenes: 5 }, source: "template" }),
  };
  const r = await tools.runTool("omni_copywrite", { name: "Nike Hoodie Black L", price: 32 }, deps);
  assert.equal(r.action, undefined, "copy generation never creates a Confirm card");
  assert.equal(r.result.ok, true);
  assert.match(r.result.note, /nothing is posted/i);
  const missing = await tools.runTool("omni_copywrite", {}, deps);
  assert.match(missing.result.error, /name/i);
  const limited = await tools.runTool("omni_copywrite", { name: "X" }, { ...depsBase, omniCopywrite: async () => ({ limited: true, error: "Customer usage limit reached. Please try again later." }) });
  assert.equal(limited.result.available, false);
});

test("reseller_scan: no photos and no barcode refused; limited budget reported not spent", async () => {
  let calls = 0;
  const deps = { ...depsBase, resellerScan: async () => { calls += 1; return { ok: true }; } };
  const empty = await tools.runTool("reseller_scan", {}, deps);
  assert.match(empty.result.error, /photos|barcode/i);
  assert.equal(calls, 0);
  const limited = await tools.runTool("reseller_scan", { barcode: "012345678905" }, { ...depsBase, resellerScan: async () => ({ limited: true, error: "Customer usage limit reached. Please try again later." }) });
  assert.equal(limited.result.available, false);
});

test("reseller_scan: tool reports the preview note and never persists — dryRun is the only path", async () => {
  let captured = null;
  const deps = {
    ...depsBase,
    resellerScan: async (input) => {
      captured = input;
      return { ok: true, analysis: { itemTitle: "Nike Hoodie Black L", sellThrough: "Available" }, listing: { title: "Nike Hoodie" } };
    },
  };
  const r = await tools.runTool("reseller_scan", { photos: [{ imageBase64: B64, mediaType: "image/png", fileName: "front.jpg" }] }, deps);
  assert.equal(r.action, undefined, "preview scan creates no Confirm card and no publish path");
  assert.equal(r.result.ok, true);
  assert.match(r.result.note, /no photo was stored|no public URL|no listing/i);
  assert.equal(captured.photos.length, 1);
  assert.equal(captured.photos[0].fileName, "front.jpg");
});

test("reseller_scan: secrets in args refused like every other tool", async () => {
  const deps = { ...depsBase, resellerScan: async () => ({ ok: true }) };
  const r = await tools.runTool("reseller_scan", { barcode: "012345678905", password: "hunter2" }, deps);
  assert.ok(r.result.error);
  assert.match(JSON.stringify(r), /never reads, types, or stores/i);
});

// ---------- resellerScan lib: dryRun never stores ----------

test("resellerScan lib: invalid input is refused before the pipeline can load or store anything", async () => {
  const { resellerScan } = loadTsModule("lib/resellerScan.ts");
  await assert.rejects(() => resellerScan({ photos: [] }), (e) => e.status === 400);
  const big = Buffer.alloc(12 * 1024 * 1024 + 1).toString("base64");
  await assert.rejects(() => resellerScan({ photos: [{ imageBase64: big, mediaType: "image/png" }] }), (e) => e.status === 400);
});

test("resellerScan lib: dryRun is hardwired in the source — no code path can persist a photo or listing", () => {
  const fs = require("node:fs");
  const src = fs.readFileSync(require("path").join(process.cwd(), "lib/resellerScan.ts"), "utf8");
  assert.ok(src.includes('formData.append("dryRun", "true")'), "dryRun=true must always be sent to the shared pipeline");
  assert.ok(!/saveListing|publishToInventory|uploadPublicImage|ensurePublicBucketExists/.test(src), "the helper must not call any persisting function directly");
});

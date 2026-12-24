"use strict";
// Step 5, part 1: read-only variation previews. eBay is always a fake; no posting or network.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");
const ts = require("typescript");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { loadTsModule } = require("../scripts/helpers/load-ts");
const { dryRunEbayVariationDraft, variationPreviewOf } = loadTsModule("lib/intake/ebayDraft.ts");
const variationDrafts = require("../lib/variationDrafts");
const tools = loadTsModule("lib/buddy/tools.ts");
const { plainData } = require("../lib/buddy/turnData");

const RULES = {
  aspects: [
    { name: "Brand", required: true, multi: false, listOnly: false, values: [] },
    { name: "Type", required: true, multi: false, listOnly: false, values: [], variation: true },
    { name: "Style", required: false, multi: false, listOnly: false, values: [], variation: true },
    { name: "Color", required: false, multi: false, listOnly: false, values: [], variation: true },
    { name: "Size", required: false, multi: false, listOnly: false, values: [], variation: true },
  ],
  conditions: [{ id: "3000", name: "Used", needs: [] }],
};
const POLICIES = {
  fulfillment_policy_id: "SHIP", payment_policy_id: "PAY", return_policy_id: "RET", merchant_location_key: "HOME",
  names: { shipping: "Flat", payment: "Pay", returns: "30 days" }, needs_weight: false,
  shipping_choice: { why: "only", options: [{ id: "SHIP", name: "Flat", by_weight: false }] },
};

function fakeEbay({ rules = RULES, policies = POLICIES } = {}) {
  const calls = [];
  const known = {
    rules: async (id) => { calls.push(["rules", id]); return rules; },
    policies: async (tenant) => { calls.push(["policies", tenant]); return policies; },
  };
  return { calls, client: new Proxy(known, { get: (target, key) => { if (key in target) return target[key]; throw new Error(`Unexpected eBay call: ${String(key)}`); } }) };
}

const option = (id, name, price, quantity, overrides = {}) => ({
  itemId: id, name, photoUrl: `https://img.test/${id}.jpg`, photos: [`https://img.test/${id}.jpg`],
  quantity, priceSuggested: price, priceBasis: "real-data", priceSource: "suggested", attributes: {}, location: null, splitToSolo: false,
  ...overrides,
});
const group = (overrides = {}) => ({
  id: "group-one", tenantId: "t1", groupKey: "pick:hand-chosen", lane: "diecast", title: "Hot Wheels Pick Your Car", itemCount: 2,
  status: "ready", handGrouped: true, brand: "Hot Wheels", categoryId: "333", condition: "Used", description: "Choose one car.",
  variations: [option("a", "Red Camaro", 12.5, 2), option("b", "Blue Mustang", 9.75, 3)],
  createdAt: "", updatedAt: "", ...overrides,
});
const item = (id, title, overrides = {}, fields = {}) => ({
  id, tenantId: "t1", photos: [`https://img.test/${id}.jpg`], stage: "review", status: "approved",
  draft: { title, brand: "Hot Wheels", description: "Choose one car.", condition: "Used", category: "Diecast Cars", ebayCategoryId: "333", specifics: { Brand: "Hot Wheels" }, ...fields },
  price: null, sku: `IN-${id.toUpperCase()}`, log: [], error: null, createdAt: "", updatedAt: "", ...overrides,
});
const items = () => [item("a", "Hot Wheels Red Camaro"), item("b", "Hot Wheels Blue Mustang")];
const stock = (overrides = {}, parent = {}) => ({
  parent: { sku: "PARENT", title: "Bath & Body Works Pick Your Bottle", description: "Choose one bottle.", condition: "Used", category_id: "333", category: "Bath", handGrouped: true, approved_at: "fixture", specifics: { Type: "Bottle" }, ...parent },
  status: "draft", variations: [
    { sku: "A", name: "Body Lotion", price: "12.50", quantity: 2, image_urls: ["https://img.test/lotion.jpg"], active: true },
    { sku: "B", name: "Body Wash", price: "9.75", quantity: 3, image_urls: ["https://img.test/wash.jpg"], active: true },
  ], ...overrides,
});

function compileComponent() {
  const filename = path.join(__dirname, "../components/EbayDraftPreview.js");
  const compiled = ts.transpileModule(fs.readFileSync(filename, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true }, fileName: filename }).outputText;
  const mod = new Module(filename, module);
  mod.filename = filename;
  mod.paths = Module._nodeModulePaths(path.dirname(filename));
  mod._compile(compiled, filename);
  return mod.exports.EbayVariationPreview;
}

function fakeDb() {
  const rows = new Map();
  return {
    rows,
    find: async (sku) => rows.get(sku) || null,
    upsert: async (row) => { rows.set(row.sku, { ...(rows.get(row.sku) || {}), ...row }); return row.sku; },
    listChildren: async (sku) => [...rows.values()].filter((r) => r.parent_sku === sku).sort((a, b) => a.variation_position - b.variation_position),
    listShells: async () => [...rows.values()].filter((r) => r.listing_config),
    remove: async (sku) => rows.delete(sku),
  };
}

function response() {
  return { headers: {}, setHeader(key, value) { this.headers[key] = value; }, status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
}

function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "variation-preview-"));
  const old = process.env.INTAKE_FILE;
  process.env.INTAKE_FILE = path.join(dir, "intake.json");
  t.after(() => { if (old === undefined) delete process.env.INTAKE_FILE; else process.env.INTAKE_FILE = old; fs.rmSync(dir, { recursive: true, force: true }); });
  return dir;
}

function storeFixtures(groupDrafts, intakeItems) {
  fs.writeFileSync(process.env.INTAKE_FILE, JSON.stringify(intakeItems));
  fs.writeFileSync(path.join(path.dirname(process.env.INTAKE_FILE), "group-drafts.json"), JSON.stringify(groupDrafts));
}

test("approved hand-grouped Lounge variations show each option and eBay rules; only fake reads occur", async (t) => {
  t.mock.method(global, "fetch", async (url) => { throw new Error(`Unexpected network: ${url}`); });
  const ebay = fakeEbay();
  const result = await dryRunEbayVariationDraft({ group: group(), items: items() }, ebay.client);
  assert.equal(result.ok, true);
  assert.deepEqual(result.problems, []);
  assert.ok(result.payload);
  assert.strictEqual(result.send, result.payload);
  assert.equal(result.send.marketplaceId, "EBAY_US");
  assert.equal(result.send.group.inventoryItemGroupKey, result.send.groupKey);
  assert.deepEqual(result.send.group.variantSKUs, ["IN-A", "IN-B"]);
  assert.deepEqual(result.send.inventoryItems.map((o) => [o.sku, o.body.availability.shipToLocationAvailability.quantity, o.body.product.imageUrls[0]]), [["IN-A", 2, "https://img.test/a.jpg"], ["IN-B", 3, "https://img.test/b.jpg"]]);
  assert.deepEqual(result.send.offers.map((o) => [o.sku, o.availableQuantity, o.pricingSummary.price.value]), [["IN-A", 2, "12.50"], ["IN-B", 3, "9.75"]]);
  assert.deepEqual(result.rules, { varyingAspect: "Type", varyingAspects: ["Type"], minVariations: 2, maxVariations: 250, photosPerOption: 1, optionNameMax: 65, aspectRule: "Use one varying aspect, such as Type or Style.", countRule: "2 to 250 options in one eBay listing.", photoRule: "At least one photo for each option." });
  assert.deepEqual(result.show.options.map((o) => [o.name, o.photoUrl, o.price, o.quantity]), [["Red Camaro", "https://img.test/a.jpg", "12.50", 2], ["Blue Mustang", "https://img.test/b.jpg", "9.75", 3]]);
  assert.equal(result.show.quantity, 5);
  assert.equal(result.show.price, "9.75");
  assert.equal(result.show.brand, "Hot Wheels");
  assert.equal(result.show.policies.shipping, "Flat");
  assert.deepEqual(ebay.calls.sort(), [["policies", "t1"], ["rules", "333"]]);
  const preview = variationPreviewOf(result);
  assert.equal(preview.kind, "variation");
  assert.equal(preview.ready, true);
  assert.match(preview.check, /^[a-f0-9]{64}$/);
  assert.equal(preview.check, variationPreviewOf(await dryRunEbayVariationDraft({ group: group(), items: items() }, ebay.client)).check);
  assert.deepEqual(preview.options, result.show.options);
  assert.equal(preview.payload, undefined);
});

test("unapproved, automatic, already listed and forbidden variations are refused before eBay reads", async () => {
  const ebay = fakeEbay();
  for (const [draft, originals, status, field] of [
    [group({ status: "draft" }), items(), 409, "approval"],
    [group({ handGrouped: false }), items(), 409, "group"],
    [group({ handGrouped: undefined, groupKey: "diecast:mainline" }), items(), 409, "group"],
    [group({ ebayListing: { id: "old" } }), items(), 409, "listed"],
    [group(), [item("a", "Hot Wheels Red Camaro", { ebayListing: { id: "old" } }), items()[1]], 409, "listed"],
    [group({ variations: [option("z", "Pokemon Base Set 2 Charizard 4/130", 4, 1), option("b", "Blue Mustang", 9, 1)] }), [], 403, "blocked"],
  ]) {
    const out = await dryRunEbayVariationDraft({ group: draft, items: originals }, ebay.client);
    assert.equal(out.gate.status, status);
    assert.equal(out.gate.field, field);
    assert.equal(out.ok, false);
    assert.equal(out.payload, null);
  }
  assert.deepEqual(ebay.calls, []);
});

test("same-brand, option minimum/maximum, names, photos, price and quantities give plain problems", async () => {
  const ebay = fakeEbay();
  const mixed = await dryRunEbayVariationDraft({ group: group(), items: [items()[0], item("b", "Matchbox Blue Mustang", {}, { brand: "Matchbox", specifics: { Brand: "Matchbox" } })] }, ebay.client);
  assert.ok(mixed.problems.some((p) => p.field === "brand" && /same brand/.test(p.text)));
  const missing = await dryRunEbayVariationDraft({ group: group({ variations: [option("a", "Red Camaro", null, 0, { photoUrl: null, photos: [] }), option("b", "Red Camaro", 9, 1)] }), items: [item("a", "Hot Wheels Red Camaro", { photos: [] }), items()[1]] }, ebay.client);
  assert.ok(missing.problems.some((p) => p.field === "photos" && /Red Camaro/.test(p.text)));
  assert.ok(missing.problems.some((p) => p.field === "price" && /Red Camaro/.test(p.text)));
  assert.ok(missing.problems.some((p) => p.field === "quantity" && /Red Camaro/.test(p.text)));
  assert.ok(missing.problems.some((p) => p.field === "options" && /used twice/.test(p.text)));
  const short = await dryRunEbayVariationDraft({ group: group({ variations: [option("a", "Red Camaro", 3, 1)] }), items: [items()[0]] }, ebay.client);
  assert.ok(short.problems.some((p) => /at least 2/.test(p.text)));
  const tooMany = Array.from({ length: 251 }, (_, i) => option(String(i), `Car ${i}`, 3, 1));
  const long = await dryRunEbayVariationDraft({ group: group({ variations: tooMany }) }, ebay.client);
  assert.ok(long.problems.some((p) => /at most 250/.test(p.text)));
  const boundary = await dryRunEbayVariationDraft({ group: group({ variations: tooMany.slice(0, 250) }) }, ebay.client);
  assert.ok(!boundary.problems.some((p) => /at most 250|at least 2/.test(p.text)));
});

test("one varying aspect is enforced, category metadata is respected, and split options are excluded", async () => {
  const ebay = fakeEbay();
  const split = await dryRunEbayVariationDraft({ group: group({ variations: [option("a", "Red Camaro", 12, 2), option("b", "Blue Mustang", 9, 3), option("c", "Split Car", null, 0, { splitToSolo: true, photoUrl: null, photos: [] })] }), items: items() }, ebay.client);
  assert.equal(split.ok, true);
  assert.deepEqual(split.show.options.map((o) => o.name), ["Red Camaro", "Blue Mustang"]);
  assert.deepEqual(split.show.inactiveOptions.map((o) => o.name), ["Split Car"]);
  assert.ok(split.notes.some((n) => /switched off or split/.test(n)));
  const multi = await dryRunEbayVariationDraft({ group: group({ variations: [option("a", "Red Camaro", 12, 2, { attributes: { color: "Red", size: "S" } }), option("b", "Blue Mustang", 9, 3, { attributes: { color: "Blue", size: "M" } })] }), items: items() }, ebay.client);
  assert.ok(multi.problems.some((p) => p.field === "aspect" && /only one varying aspect/.test(p.text)));
  const styleRules = { ...RULES, aspects: RULES.aspects.map((a) => a.name === "Type" ? { ...a, required: false, variation: false } : a) };
  const style = await dryRunEbayVariationDraft({ group: group(), items: items() }, fakeEbay({ rules: styleRules }).client);
  assert.equal(style.rules.varyingAspect, "Style");
  assert.equal(style.ok, true);
  const disabled = await dryRunEbayVariationDraft({ group: group({ variationAspect: "Type" }), items: items() }, fakeEbay({ rules: styleRules }).client);
  assert.ok(disabled.problems.some((p) => p.field === "aspect" && /does not let/.test(p.text)));
});

test("manual provenance is explicit; unknown and automatic keys never qualify", () => {
  assert.equal(variationDrafts.isHandGrouped({ groupKey: "pick:legacy-hand-pick" }), true);
  assert.equal(variationDrafts.isHandGrouped({ handGrouped: true, groupKey: "custom:manual" }), true);
  for (const groupKey of ["diecast:mainline", "cards:commons:base", "auto:group", "automatic-group", "group:unknown", "pick:old:part-2"]) {
    assert.equal(variationDrafts.isHandGrouped({ groupKey }), false, groupKey);
    assert.equal(variationDrafts.isHandGrouped({ groupKey, handGrouped: true }), false, groupKey);
  }
  assert.equal(variationDrafts.isHandGrouped({ groupKey: "pick:old", handGrouped: false }), false);
  assert.equal(variationDrafts.isHandGrouped({ listing_config: { kind: "variation", buying: {} } }), true);
  assert.equal(variationDrafts.isHandGrouped({ listing_config: { kind: "variation", groupKey: "hygiene:soap" } }), false);
  assert.equal(variationDrafts.isHandGrouped({ listing_config: { kind: "variation" } }), false);
});

test("stock variation drafts reuse the saved option model and keep approval/manual grouping gates", async () => {
  const db = fakeDb();
  const input = stock();
  await variationDrafts.saveDraft(db, { parent: { ...input.parent, brand: "Bath & Body Works", variationAspect: "Style", specifics: { Type: "Bottle" } }, variations: input.variations, buying: {} });
  db.rows.get("PARENT").approved_at = "fixture";
  const reopened = await variationDrafts.loadDraft(db, "PARENT");
  assert.equal(reopened.parent.handGrouped, true);
  assert.equal(reopened.parent.brand, "Bath & Body Works");
  assert.equal(reopened.parent.variationAspect, "Style");
  assert.equal(reopened.parent.approved_at, "fixture");
  const ebay = fakeEbay();
  const preview = await dryRunEbayVariationDraft({ stock: reopened, tenantId: "t1" }, ebay.client);
  assert.equal(preview.ok, true);
  assert.deepEqual(preview.show.options.map((o) => [o.name, o.price, o.quantity]), [["Body Lotion", "12.50", 2], ["Body Wash", "9.75", 3]]);
  assert.equal(preview.rules.varyingAspect, "Style");
  assert.equal((await dryRunEbayVariationDraft({ stock: stock({}, { approved_at: null }) }, ebay.client)).gate.field, "approval");
  assert.equal((await dryRunEbayVariationDraft({ stock: stock({}, { handGrouped: false }) }, ebay.client)).gate.field, "group");
  assert.equal((await dryRunEbayVariationDraft({ stock: stock({}, { ebay_listing_id: "old" }) }, ebay.client)).gate.field, "listed");
  assert.equal(ebay.calls.length, 2);
});

test("stock parent approval marks only the hand-grouped shell and never posts", async () => {
  const db = fakeDb();
  const input = stock();
  await variationDrafts.saveDraft(db, { parent: input.parent, variations: input.variations });
  const { stockStage, missingForApproval } = require("../lib/stockList");
  const { act } = require("../lib/stockActions");
  const deps = {
    getStockItem: async (tenant, sku) => { assert.equal(tenant, "t1"); return db.find(sku); },
    updateStockItem: async (tenant, sku, changes) => { assert.equal(tenant, "t1"); await db.upsert({ sku, ...changes }); return db.rows.get(sku); },
    loadVariationDraft: async (tenant, sku) => { assert.equal(tenant, "t1"); return variationDrafts.loadDraft(db, sku); },
  };
  assert.equal(stockStage(db.rows.get("PARENT")), "needs_review");
  assert.deepEqual(missingForApproval(db.rows.get("PARENT")), []);
  const approved = await act({ tenantId: "t1" }, { action: "approve", sku: "PARENT" }, deps);
  assert.equal(approved.error, undefined);
  assert.equal(approved.item.quantity, 0);
  assert.equal(db.rows.get("PARENT").quantity, 0);
  assert.equal(db.rows.get("PARENT").status, "draft");
  assert.ok(db.rows.get("PARENT").approved_at);
  assert.equal(db.rows.get("A").approved_at, undefined);
  assert.equal((await variationDrafts.loadDraft(db, "PARENT")).parent.approved_at, db.rows.get("PARENT").approved_at);
  assert.equal(stockStage(db.rows.get("PARENT")), "ready");
  assert.equal((await act({ tenantId: "t1" }, { action: "unapprove", sku: "PARENT" }, deps)).error, undefined);
  assert.equal(stockStage(db.rows.get("PARENT")), "needs_review");
  db.rows.get("PARENT").listing_config = { kind: "variation", groupKey: "diecast:mainline" };
  assert.equal(stockStage(db.rows.get("PARENT")), "intake");
  assert.equal((await act({ tenantId: "t1" }, { action: "approve", sku: "PARENT" }, deps)).status, 409);
  assert.equal(db.rows.get("PARENT").approved_at, null);
});

test("automatic Lounge group drafts cannot be approved, and automatic stock provenance survives a save", async (t) => {
  temp(t);
  storeFixtures([group({ id: "auto", handGrouped: false, groupKey: "diecast:mainline", status: "draft" })], []);
  const groupDrafts = loadTsModule("lib/intake/groupDrafts.ts");
  assert.equal(groupDrafts.approveGroupDraft("t1", "auto"), null);
  assert.equal(groupDrafts.getGroupDraft("t1", "auto").status, "draft");
  const db = fakeDb();
  const input = stock();
  await variationDrafts.saveDraft(db, { parent: { ...input.parent, handGrouped: false, groupKey: "diecast:mainline" }, variations: input.variations });
  await variationDrafts.saveDraft(db, { parent: { sku: "PARENT", title: "Hot Wheels Pick Your Car" }, variations: input.variations });
  assert.equal(db.rows.get("PARENT").listing_config.groupKey, "diecast:mainline");
  assert.equal(db.rows.get("PARENT").listing_config.handGrouped, false);
  assert.equal((await variationDrafts.loadDraft(db, "PARENT")).parent.handGrouped, false);
});

test("the existing GET route scopes group/stock previews to the account and never writes", async (t) => {
  temp(t);
  storeFixtures([group(), group({ id: "waiting", status: "draft" }), group({ id: "theirs", tenantId: "t2" })], items());
  const auth = require("../lib/requireSession");
  let session = { tenantId: "t1" };
  t.mock.method(auth, "requireSession", async (_req, res) => session || (res.status(401).json({ ok: false }), null));
  const { previewHandler } = loadTsModule("pages/api/intake/ebay-preview.ts");
  const ebay = fakeEbay();
  const handler = previewHandler({ ebayReads: ebay.client, loadStock: async (tenant, sku) => tenant === "t1" && sku === "PARENT" ? stock() : null });
  const invoke = async (query, method = "GET") => { const res = response(); await handler({ method, query, headers: {} }, res); return res; };
  const before = fs.readFileSync(process.env.INTAKE_FILE, "utf8");
  const groupPath = path.join(path.dirname(process.env.INTAKE_FILE), "group-drafts.json");
  const groupBefore = fs.readFileSync(groupPath, "utf8");
  assert.equal((await invoke({ groupId: "group-one" }, "POST")).code, 405);
  assert.equal((await invoke({ groupId: "waiting" })).code, 409);
  assert.equal((await invoke({ groupId: "theirs" })).code, 404);
  assert.equal((await invoke({ groupId: "missing" })).code, 404);
  assert.equal((await invoke({ parentSku: "missing" })).code, 404);
  assert.equal((await invoke({ groupId: "group-one", id: "a" })).code, 400);
  session = null;
  assert.equal((await invoke({ groupId: "group-one" })).code, 401);
  assert.deepEqual(ebay.calls, []);
  session = { tenantId: "t1" };
  const groupRes = await invoke({ groupId: "group-one" });
  assert.equal(groupRes.code, 200);
  assert.equal(groupRes.headers["Cache-Control"], "private, no-store, max-age=0");
  assert.equal(groupRes.body.preview.ready, true);
  assert.match(groupRes.body.preview.check, /^[a-f0-9]{64}$/);
  const stockRes = await invoke({ parentSku: "PARENT" });
  assert.equal(stockRes.code, 200);
  assert.equal(stockRes.body.preview.show.options.length, 2);
  assert.match(stockRes.body.preview.check, /^[a-f0-9]{64}$/);
  assert.equal(fs.readFileSync(process.env.INTAKE_FILE, "utf8"), before);
  assert.equal(fs.readFileSync(groupPath, "utf8"), groupBefore);
  assert.equal(ebay.calls.length, 4);
});

test("Buddy exposes the same preview and plain option list; Stock button and component remain read-only", async () => {
  const ebay = fakeEbay();
  const deps = { listProducts: async () => [], listOrders: async () => [], listLoungeItems: async () => items(), listGroupDrafts: async () => [group()], loadVariationDraft: async (sku) => sku === "PARENT" ? stock() : null, ebayReads: ebay.client };
  const buddy = await tools.runTool("lounge_ebay_preview", { groupId: "group-one" }, deps);
  assert.equal(buddy.action, undefined);
  assert.equal(buddy.result.preview.ready, true);
  assert.match(plainData("lounge_ebay_preview", buddy.result), /Red Camaro: \$12\.50, 2 units, photo/);
  assert.match(plainData("lounge_ebay_preview", buddy.result), /2 to 250 options/);
  assert.match(plainData("lounge_ebay_preview", buddy.result), /Nothing has been posted/);
  assert.equal((await tools.runTool("lounge_ebay_preview", { parentSku: "PARENT" }, deps)).result.preview.show.options.length, 2);
  assert.match(tools.TOOL_HELP, /lounge_ebay_preview.*groupId.*parentSku/);
  assert.deepEqual(tools.BUDDY_TOOL_ROUTES.lounge_ebay_preview, ["/api/intake/ebay-preview"]);
  const Component = compileComponent();
  const html = renderToStaticMarkup(React.createElement(Component, { data: buddy.result.preview }));
  assert.match(html, /What eBay will show/);
  assert.match(html, /Red Camaro/);
  assert.match(html, /Blue Mustang/);
  assert.match(html, /Quantity/);
  assert.match(html, /2 to 250 options/);
  assert.match(html, /At least one photo/);
  assert.doesNotMatch(html, /Post to eBay|Use this one for all drafts/);
  const page = fs.readFileSync(path.join(__dirname, "../pages/stock.js"), "utf8");
  assert.match(page, /canPreview && <button[^\n]*See what eBay will show/);
  assert.match(page, /gd\.status === "ready" \|\| gd\.status === "approved"/);
  assert.doesNotMatch(page, /collect here automatically/);
});

"use strict";
// STEP 5, part 2: confirmed eBay Inventory API variations. No live eBay or database calls.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const ts = require("typescript");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { loadTsModule } = require("../scripts/helpers/load-ts");
const draft = loadTsModule("lib/intake/ebayDraft.ts");
const service = loadTsModule("lib/intake/ebayVariationPost.ts");
const tools = loadTsModule("lib/buddy/tools.ts");
const { EbayInventoryGroupClient } = require("../lib/channels/ebayInventoryGroup");

const RULES = { aspects: [{ name: "Brand", required: true, multi: false, listOnly: false, values: [] }, { name: "Type", required: true, multi: false, listOnly: false, values: [], variation: true }, { name: "Style", required: false, multi: false, listOnly: false, values: [], variation: true }], conditions: [{ id: "3000", name: "Used", needs: [] }] };
const POLICIES = { fulfillment_policy_id: "SHIP", payment_policy_id: "PAY", return_policy_id: "RET", merchant_location_key: "HOME", names: { shipping: "Flat", payment: "Pay", returns: "30 days" } };
const NOW = new Date("2026-12-24T12:00:00.000Z");
const LISTING = { id: "9001", url: "https://www.ebay.com/itm/9001", listedAt: NOW.toISOString(), groupKey: draft.variationGroupKey("t1", "group:group-one"), inStock: true, stockError: null };
const option = (id, name, price, quantity, overrides = {}) => ({ itemId: id, sku: `IN-${id.toUpperCase()}`, name, photoUrl: `https://img.test/${id}.jpg`, photos: [`https://img.test/${id}.jpg`], quantity, priceSuggested: price, priceBasis: "real-data", priceSource: "suggested", attributes: {}, location: null, splitToSolo: false, ...overrides });
const group = (overrides = {}) => ({ id: "group-one", tenantId: "t1", groupKey: "pick:hand-chosen", lane: "diecast", title: "Hot Wheels Pick Your Car", itemCount: 2, status: "ready", handGrouped: true, brand: "Hot Wheels", categoryId: "333", condition: "Used", description: "Choose one car.", variations: [option("a", "Red Camaro", 12.5, 2), option("b", "Blue Mustang", 9.75, 3)], createdAt: "", updatedAt: "", ...overrides });
const item = (id, title) => ({ id, tenantId: "t1", photos: [`https://img.test/${id}.jpg`], stage: "review", status: "approved", draft: { title, brand: "Hot Wheels", description: "Choose one car.", condition: "Used", category: "Diecast Cars", ebayCategoryId: "333", specifics: { Brand: "Hot Wheels" } }, price: null, sku: `IN-${id.toUpperCase()}`, log: [], error: null, createdAt: "", updatedAt: "" });
const items = () => [item("a", "Hot Wheels Red Camaro"), item("b", "Hot Wheels Blue Mustang")];
const raw = (sku, quantity, changes = {}) => ({ sku, tenant_id: "t1", title: sku, quantity, price: 8, status: "draft", updated_at: `v-${sku}`, ...changes });

function fakeReads() {
  const calls = [];
  return { calls, client: { rules: async (category) => { calls.push(["rules", category]); return RULES; }, policies: async (tenant) => { calls.push(["policies", tenant]); return POLICIES; } } };
}

function fakeStore(rows = []) {
  const data = new Map(rows.map((row) => [row.sku, structuredClone(row)]));
  const calls = [];
  const failures = new Map();
  const store = {
    async get(tenant, sku) { assert.equal(tenant, "t1"); calls.push(["get", sku]); if (failures.get(`get:${sku}`)) throw new Error(failures.get(`get:${sku}`)); return data.get(sku) ? structuredClone(data.get(sku)) : null; },
    async insert(row) { assert.equal(row.tenant_id, "t1"); calls.push(["insert", row.sku, row]); if (failures.get(`insert:${row.sku}`)) throw new Error(failures.get(`insert:${row.sku}`)); const saved = { ...row, updated_at: `v-${row.sku}` }; data.set(row.sku, saved); return structuredClone(saved); },
    async update(tenant, sku, change, expected) { assert.equal(tenant, "t1"); calls.push(["update", sku, change, expected]); if (failures.get(`update:${sku}`)) throw new Error(failures.get(`update:${sku}`)); const old = data.get(sku); if (!old || (expected && old.updated_at !== expected)) return null; const saved = { ...old, ...change, updated_at: `v-${sku}-${calls.length}` }; data.set(sku, saved); return structuredClone(saved); },
  };
  return { store, data, calls, failures };
}

function setup(overrides = {}, rows = []) {
  const state = { group: group(overrides), items: items(), saves: [], itemSaves: [] };
  const reads = fakeReads();
  const stock = fakeStore(rows);
  const ebayCalls = [];
  const ebay = {
    async post(tenant, payload) { assert.equal(tenant, "t1"); ebayCalls.push(["post", tenant, payload]); return { listingId: "9001", offerIds: { "IN-A": "oa", "IN-B": "ob" } }; },
    async withdraw(tenant, key, skus, listing) { ebayCalls.push(["withdraw", tenant, key, skus, listing]); return { ended: true }; },
    async edit(tenant, key, listing, sku, change) { ebayCalls.push(["edit", tenant, key, listing, sku, change]); return { updated: true }; },
  };
  const deps = {
    ebay, ebayReads: reads.client, stock: stock.store, now: () => NOW,
    group: (tenant, id) => tenant === "t1" && (id === state.group.id || id === state.group.groupKey) ? structuredClone(state.group) : null,
    item: (tenant, id) => tenant === "t1" ? structuredClone(state.items.find((i) => i.id === id) || null) : null,
    saveGroup: (tenant, id, change) => { assert.equal(tenant, "t1"); if (id !== state.group.id) return null; const patch = change(state.group); state.saves.push(patch); state.group = { ...state.group, ...patch }; return structuredClone(state.group); },
    saveItem: (tenant, id, change) => { assert.equal(tenant, "t1"); const i = state.items.find((x) => x.id === id); if (!i) return null; const patch = change(i); state.itemSaves.push([id, patch]); Object.assign(i, patch); return structuredClone(i); },
  };
  return { state, stock, ebayCalls, ebay, deps, reads };
}

const stockInput = (overrides = {}, parent = {}) => ({ parent: { sku: "PARENT", title: "Bath & Body Works Pick Your Bottle", description: "Choose one bottle.", condition: "Used", category_id: "333", category: "Bath", handGrouped: true, approved_at: "fixture", specifics: { Type: "Bottle" }, ...parent }, status: "draft", variations: [ { sku: "A", name: "Body Lotion", price: "12.50", quantity: 2, image_urls: ["https://img.test/lotion.jpg"], active: true }, { sku: "B", name: "Body Wash", price: "9.75", quantity: 3, image_urls: ["https://img.test/wash.jpg"], active: true } ], ...overrides });

function setupStock() {
  const parent = raw("PARENT", 0, { title: "Bath & Body Works Pick Your Bottle", approved_at: "fixture", listing_config: { kind: "variation", handGrouped: true, buying: {} } });
  const stock = fakeStore([parent, raw("A", 2, { parent_sku: "PARENT", variation_name: "Body Lotion", price: 12.5, image_urls: ["https://img.test/lotion.jpg"] }), raw("B", 3, { parent_sku: "PARENT", variation_name: "Body Wash", price: 9.75, image_urls: ["https://img.test/wash.jpg"] })]);
  const reads = fakeReads(), ebayCalls = [];
  const ebay = { async post(tenant, payload) { ebayCalls.push(["post", tenant, payload]); return { listingId: "9001" }; }, async withdraw(tenant, key, skus, listing) { ebayCalls.push(["withdraw", tenant, key, skus, listing]); return { ended: true }; }, async edit(tenant, key, listing, sku, change) { ebayCalls.push(["edit", tenant, key, listing, sku, change]); return { updated: true }; } };
  const deps = { ebay, ebayReads: reads.client, stock: stock.store, now: () => NOW, loadStock: async (tenant, sku) => {
    assert.equal(tenant, "t1"); const p = stock.data.get(sku); if (!p) return null;
    return { parent: { ...stockInput().parent, sku, ebayListing: p.listing_config?.ebayListing, status: p.status }, status: p.status, variations: [...stock.data.values()].filter((r) => r.parent_sku === sku).map((r) => ({ sku: r.sku, name: r.variation_name, price: String(r.price), quantity: r.quantity, image_urls: r.image_urls, active: r.variation_active !== false })) };
  } };
  return { stock, reads, ebayCalls, deps };
}

async function check(f, target = { groupId: "group-one" }) {
  const g = target.groupId ? f.state.group : null;
  const s = target.parentSku ? await f.deps.loadStock("t1", target.parentSku) : null;
  return draft.variationPreviewOf(await draft.dryRunEbayVariationDraft({ group: g, items: g ? f.state.items : [], stock: s, tenantId: "t1" }, f.reads.client)).check;
}

const act = (f, args = {}) => service.actOnEbayVariation("t1", { groupId: "group-one", confirm: "CONFIRM", ...args }, f.deps);

function component(file) {
  const filename = path.join(__dirname, "..", file);
  const compiled = ts.transpileModule(fs.readFileSync(filename, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true }, fileName: filename }).outputText;
  const mod = new Module(filename, module); mod.filename = filename; mod.paths = Module._nodeModulePaths(path.dirname(filename)); mod._compile(compiled, filename); return mod.exports;
}

test("post requires explicit Confirm, a single eBay destination, an exact preview and a safe draft", async () => {
  const f = setup();
  assert.equal((await act(f, { confirm: undefined })).status, 400);
  assert.equal((await act(f, { confirm: "yes" })).status, 400);
  for (const platforms of [[], ["ebay", "etsy"], ["facebook"]]) assert.equal((await act(f, { platforms })).status, 400);
  assert.equal((await act(f, { platform: "shopify" })).status, 400);
  assert.equal((await act(f, { parentSku: "PARENT" })).status, 400);
  assert.equal((await service.actOnEbayVariation("t1", {}, f.deps)).status, 400);
  assert.equal((await act(f, { check: "wrong" })).status, 409);
  assert.equal((await act(f, { check: "" })).status, 409);
  assert.equal((await act(f, { operation: "wrong", check: "x" })).status, 400);
  assert.deepEqual(f.ebayCalls, []);
  assert.deepEqual(f.state.saves, []);
  const no = setup({ status: "draft" }); assert.equal((await act(no, { check: "x" })).status, 409); assert.deepEqual(no.reads.calls, []);
  const auto = setup({ handGrouped: false }); assert.equal((await act(auto, { check: "x" })).status, 409); assert.deepEqual(auto.reads.calls, []);
  const listed = setup({ ebayListing: LISTING }); assert.equal((await act(listed, { check: "x" })).status, 409); assert.equal((await act(listed, { check: "x" })).body.alreadyListed, true); assert.deepEqual(listed.reads.calls, []);
  const forbidden = setup({ variations: [option("a", "Pokemon Base Set 2 Charizard 4/130", 12, 2), option("b", "Blue Mustang", 9, 3)] }); assert.equal((await act(forbidden, { check: "x" })).status, 403); assert.deepEqual(forbidden.ebayCalls, []);
});

test("one post sends exact option payloads, shares one listing ID and saves an independent stock baseline per option", async () => {
  const f = setup({ variations: [option("a", "Red Camaro", 12.5, 2, { sku: undefined }), option("b", "Blue Mustang", 9.75, 3)] }, [raw("IN-A", 4, { listing_config: { keep: true } })]);
  const checkValue = await check(f);
  const out = await act(f, { check: checkValue, platforms: ["ebay"], confirm: true });
  assert.equal(out.status, 200); assert.equal(out.posted, true); assert.equal(out.body.listing.inStock, true);
  assert.equal(f.ebayCalls.length, 1);
  const [method, tenant, payload] = f.ebayCalls[0]; assert.equal(method, "post"); assert.equal(tenant, "t1"); assert.equal(payload.marketplaceId, "EBAY_US");
  assert.equal(payload.groupKey, LISTING.groupKey); assert.equal(payload.group.inventoryItemGroupKey, LISTING.groupKey);
  assert.deepEqual(payload.group.variantSKUs, ["IN-A", "IN-B"]); assert.deepEqual(payload.group.variesBy.specifications, [{ name: "Type", values: ["Red Camaro", "Blue Mustang"] }]);
  assert.deepEqual(payload.group.imageUrls, ["https://img.test/a.jpg", "https://img.test/b.jpg"]);
  assert.deepEqual(payload.inventoryItems.map((o) => [o.sku, o.body.availability.shipToLocationAvailability.quantity, o.body.product.imageUrls, o.body.product.aspects.Type]), [["IN-A", 2, ["https://img.test/a.jpg"], ["Red Camaro"]], ["IN-B", 3, ["https://img.test/b.jpg"], ["Blue Mustang"]]]);
  assert.deepEqual(payload.offers.map((o) => [o.sku, o.availableQuantity, o.pricingSummary.price.value, o.categoryId]), [["IN-A", 2, "12.50", "333"], ["IN-B", 3, "9.75", "333"]]);
  assert.deepEqual(payload.offers[0].listingPolicies, { fulfillmentPolicyId: "SHIP", paymentPolicyId: "PAY", returnPolicyId: "RET" });
  assert.deepEqual(f.state.group.variations.map((v) => v.sku), ["IN-A", "IN-B"]);
  assert.equal(f.state.group.ebayListing.id, "9001"); assert.equal(f.state.group.ebayListing.check, checkValue); assert.equal(f.state.group.status, "approved");
  assert.equal(f.state.saves[0].ebayListing.inStock, false); assert.equal(f.state.saves[1].ebayListing.inStock, true);
  assert.equal(f.stock.data.get("IN-A").quantity, 4); assert.equal(f.stock.data.get("IN-A").last_ebay_quantity, 2); assert.equal(f.stock.data.get("IN-A").listing_config.keep, true);
  assert.equal(f.stock.data.get("IN-B").quantity, 3); assert.equal(f.stock.data.get("IN-B").last_ebay_quantity, 3); assert.equal(f.stock.data.get("IN-B").price, 9.75);
  for (const sku of ["IN-A", "IN-B"]) { const row = f.stock.data.get(sku); assert.equal(row.ebay_listing_id, "9001"); assert.equal(row.status, "active"); assert.deepEqual(row.listing_config.variationGroup, { groupId: "group-one", groupKey: LISTING.groupKey }); }
  assert.equal((await act(f, { check: checkValue })).status, 409); assert.equal(f.ebayCalls.length, 1);
});

test("stock conflicts and overselling stop posting, and concurrent taps only post once even through group aliases", async () => {
  const conflict = setup({}, [raw("IN-A", 2, { ebay_listing_id: "other" })]);
  assert.match((await act(conflict, { check: await check(conflict) })).body.error, /another eBay listing/); assert.deepEqual(conflict.ebayCalls, []);
  const short = setup({}, [raw("IN-B", 1)]); assert.match((await act(short, { check: await check(short) })).body.error, /only 1 in stock/); assert.deepEqual(short.ebayCalls, []);
  const offline = setup(); offline.stock.failures.set("get:IN-A", "offline"); const unavailable = await act(offline, { check: await check(offline) }); assert.equal(unavailable.status, 502); assert.deepEqual(offline.ebayCalls, []);
  const f = setup(); const checkValue = await check(f); let release; const wait = new Promise((resolve) => { release = resolve; });
  f.ebay.post = async (tenant, payload) => { f.ebayCalls.push(["post", tenant, payload]); await wait; return { listingId: "9001" }; };
  const first = act(f, { check: checkValue }); const second = act(f, { groupId: "pick:hand-chosen", check: checkValue }); const stale = act(f, { check: "changed" });
  assert.equal((await stale).status, 409);
  await new Promise((resolve) => setImmediate(resolve)); assert.equal(f.ebayCalls.length, 1); release();
  const [one, two] = await Promise.all([first, second]); assert.equal(one.posted, true); assert.equal(two.posted, false); assert.equal(f.ebayCalls.length, 1);
});

test("partial stock failures are reported and retried locally without reposting or resetting an already linked option", async () => {
  const f = setup({}, [raw("IN-A", 2)]); f.stock.failures.set("insert:IN-B", "database offline");
  const checkValue = await check(f); const posted = await act(f, { check: checkValue });
  assert.equal(posted.status, 200); assert.equal(posted.body.listing.inStock, false); assert.match(posted.body.warning, /Blue Mustang.*database offline/); assert.equal(f.ebayCalls.length, 1);
  const status = await service.variationStatus("t1", { groupId: "group-one" }, f.deps); assert.equal(status.body.manageable, true); assert.equal(status.body.listing.inStock, false);
  assert.equal((await act(f, { operation: "linkStock", check: "wrong" })).status, 409);
  assert.equal((await act(f, { operation: "linkStock", confirm: undefined, check: status.body.listing.check })).status, 400);
  assert.equal((await act(f, { operation: "post", check: checkValue })).status, 409);
  f.stock.failures.delete("insert:IN-B"); const updatesBefore = f.stock.calls.filter((c) => c[0] === "update" && c[1] === "IN-A").length;
  const retry = await act(f, { operation: "linkStock", check: status.body.listing.check });
  assert.equal(retry.status, 200); assert.equal(retry.body.listing.inStock, true); assert.equal(f.ebayCalls.length, 1);
  assert.equal(f.stock.calls.filter((c) => c[0] === "update" && c[1] === "IN-A").length, updatesBefore);
  assert.equal(f.stock.data.get("IN-B").last_ebay_quantity, 3); assert.equal(f.stock.data.get("IN-B").ebay_listing_id, "9001");
  assert.equal((await act(f, { operation: "linkStock", check: status.body.listing.check })).status, 409);
});

test("stock drafts retain a zero-count shell and link real child rows to the same listing", async () => {
  const f = setupStock(); const target = { groupId: undefined, parentSku: "PARENT" }; const checkValue = await check(f, target);
  const result = await service.actOnEbayVariation("t1", { ...target, check: checkValue, confirm: "CONFIRM" }, f.deps);
  assert.equal(result.status, 200); assert.equal(result.body.listing.inStock, true); assert.equal(f.ebayCalls.length, 1);
  const parent = f.stock.data.get("PARENT"); assert.equal(parent.quantity, 0); assert.equal(parent.ebay_listing_id, undefined); assert.equal(parent.listing_config.ebayListing.id, "9001"); assert.equal(parent.listing_config.handGrouped, true);
  assert.deepEqual(["A", "B"].map((sku) => [f.stock.data.get(sku).ebay_listing_id, f.stock.data.get(sku).last_ebay_quantity]), [["9001", 2], ["9001", 3]]);
  const status = await service.variationStatus("t1", target, f.deps); assert.equal(status.body.live, true); assert.equal(status.body.manageable, true); assert.equal(status.body.options[0].check, service.variationOptionCheck(parent.listing_config.ebayListing, status.body.options[0]));
  const edit = await service.actOnEbayVariation("t1", { ...target, operation: "editOption", sku: "B", quantity: 0, check: status.body.options[1].check, confirm: "CONFIRM" }, f.deps);
  assert.equal(edit.status, 200); assert.equal(f.stock.data.get("B").quantity, 0); assert.equal(f.stock.data.get("B").status, "out_of_stock"); assert.equal(f.stock.data.get("B").last_ebay_quantity, 0); assert.equal(f.stock.data.get("A").quantity, 2);
});

test("live option edits are eBay-first, scoped to one option and persist local failures independently", async () => {
  const f = setup({ ebayListing: LISTING }, [raw("IN-A", 2, { ebay_listing_id: "9001", last_ebay_quantity: 2, status: "active" }), raw("IN-B", 3, { ebay_listing_id: "9001", last_ebay_quantity: 3, status: "active" })]);
  const status = await service.variationStatus("t1", { groupId: "group-one" }, f.deps); const optionCheck = status.body.options[0].check;
  assert.equal((await act(f, { operation: "editOption", sku: "IN-A", itemId: "a", price: 10, check: optionCheck })).status, 400);
  assert.equal((await act(f, { operation: "editOption", sku: "IN-A", quantity: 1.5, check: optionCheck })).status, 400);
  assert.equal((await act(f, { operation: "editOption", sku: "IN-A", quantity: -1, check: optionCheck })).status, 400);
  assert.equal((await act(f, { operation: "editOption", sku: "IN-A", price: "1.234", check: optionCheck })).status, 400);
  assert.equal((await act(f, { operation: "editOption", sku: "IN-A", price: 10, check: "old" })).status, 409); assert.deepEqual(f.ebayCalls, []);
  f.ebay.edit = async (tenant, key, listing, sku, change) => { if (!f.ebayCalls.length) { assert.equal(f.state.group.variations[0].priceSuggested, 12.5); assert.equal(f.stock.data.get("IN-A").quantity, 2); } f.ebayCalls.push(["edit", tenant, key, listing, sku, change]); return { updated: true }; };
  const edit = await act(f, { operation: "editOption", itemId: "a", price: " 13.25 ", quantity: "0", check: optionCheck });
  assert.equal(edit.status, 200); assert.deepEqual(f.ebayCalls[0], ["edit", "t1", LISTING.groupKey, "9001", "IN-A", { price: "13.25", quantity: 0 }]);
  assert.equal(f.state.group.variations[0].priceSuggested, 13.25); assert.equal(f.state.group.variations[0].priceSource, "owner"); assert.equal(f.state.group.variations[0].quantity, 0);
  assert.deepEqual(f.state.itemSaves, [["a", { manualPrice: 13.25, quantity: 0 }]]); assert.equal(f.stock.data.get("IN-A").status, "out_of_stock"); assert.equal(f.stock.data.get("IN-A").last_ebay_quantity, 0); assert.equal(f.stock.data.get("IN-B").last_ebay_quantity, 3);
  const after = await service.variationStatus("t1", { groupId: "group-one" }, f.deps); assert.notEqual(after.body.options[0].check, optionCheck);
  assert.equal((await act(f, { operation: "editOption", sku: "IN-A", quantity: 1, check: optionCheck })).status, 409);
  f.stock.failures.set("update:IN-A", "stock failed"); const failedStock = await act(f, { operation: "editOption", sku: "IN-A", price: 14, check: after.body.options[0].check }); assert.equal(failedStock.status, 200); assert.match(failedStock.body.warning, /Changed on eBay.*stock failed/); assert.equal(f.state.group.variations[0].priceSuggested, 14);
  f.stock.failures.clear(); f.deps.saveGroup = () => null; const latest = await service.variationStatus("t1", { groupId: "group-one" }, f.deps); const failedGroup = await act(f, { operation: "editOption", sku: "IN-A", price: 15, check: latest.body.options[0].check }); assert.equal(failedGroup.status, 200); assert.match(failedGroup.body.warning, /group changed/); assert.equal(f.stock.data.get("IN-A").price, 15);
  const previous = f.ebayCalls.length; f.ebay.edit = async () => { throw Object.assign(new Error("not accepted"), { statusCode: 409 }); }; const refused = await act(f, { operation: "editOption", sku: "IN-A", price: 16, check: latest.body.options[0].check }); assert.equal(refused.status, 409); assert.equal(f.ebayCalls.length, previous); assert.equal(f.stock.data.get("IN-A").price, 15);
});

test("pull-back ends the group once, clears only matching option links and does not change another listing", async () => {
  const f = setup({ ebayListing: LISTING }, [raw("IN-A", 2, { ebay_listing_id: "9001", last_ebay_quantity: 2, listing_config: { keep: true, variationGroup: { groupId: "group-one", groupKey: LISTING.groupKey } } }), raw("IN-B", 3, { ebay_listing_id: "other", last_ebay_quantity: 3 })]);
  const status = await service.variationStatus("t1", { groupId: "group-one" }, f.deps);
  assert.equal((await act(f, { operation: "pullBack", check: "wrong" })).status, 409); assert.deepEqual(f.ebayCalls, []);
  f.ebay.withdraw = async () => { throw new Error("offline"); }; assert.equal((await act(f, { operation: "pullBack", check: status.body.listing.check })).status, 502); assert.equal(f.stock.data.get("IN-A").ebay_listing_id, "9001");
  f.ebay.withdraw = async (tenant, key, skus, listing) => { f.ebayCalls.push(["withdraw", tenant, key, skus, listing]); return { ended: true }; };
  const ended = await act(f, { operation: "pullBack", check: status.body.listing.check }); assert.equal(ended.status, 200); assert.deepEqual(f.ebayCalls, [["withdraw", "t1", LISTING.groupKey, ["IN-A", "IN-B"], "9001"]]); assert.equal(ended.body.listing.endedAt, NOW.toISOString());
  assert.equal(f.stock.data.get("IN-A").ebay_listing_id, null); assert.equal(f.stock.data.get("IN-A").last_ebay_quantity, null); assert.deepEqual(f.stock.data.get("IN-A").listing_config, { keep: true }); assert.equal(f.stock.data.get("IN-B").ebay_listing_id, "other");
  assert.equal((await act(f, { operation: "pullBack", check: status.body.listing.check })).status, 409); assert.equal(f.ebayCalls.length, 1);
});

test("Buddy proposes post, edit, pull-back and stock retry without writing; UI distinguishes action and photo cards", async () => {
  const f = setup(); const buddy = { tenantId: "t1", listProducts: async () => [], listOrders: async () => [], listLoungeItems: async () => f.state.items, listGroupDrafts: async () => [f.state.group], ebayReads: f.reads.client };
  const post = await tools.runTool("propose_variation_ebay_post", { groupId: "group-one" }, buddy); assert.equal(post.action.type, "variation_ebay_action"); assert.equal(post.action.operation, "post"); assert.match(post.action.summary, /eBay only/i); assert.deepEqual(f.ebayCalls, []); assert.deepEqual(f.state.saves, []);
  f.state.group.ebayListing = { ...LISTING, inStock: false };
  const status = await tools.runTool("variation_ebay_status", { groupId: "group-one" }, buddy); assert.equal(status.result.live, true); assert.equal(status.action, undefined);
  const link = await tools.runTool("propose_variation_ebay_stock_link", { groupId: "group-one" }, buddy); assert.equal(link.action.operation, "linkStock"); assert.match(link.action.summary, /nothing is posted again/i); assert.deepEqual(f.ebayCalls, []);
  const pull = await tools.runTool("propose_variation_ebay_pullback", { groupId: "group-one" }, buddy); assert.equal(pull.action.operation, "pullBack"); assert.equal(pull.action.check, status.result.listing.check);
  const edit = await tools.runTool("propose_variation_ebay_edit", { groupId: "group-one", itemId: "a", price: 13.5 }, buddy); assert.equal(edit.action.operation, "editOption"); assert.equal(edit.action.price, "13.50"); assert.equal(edit.action.check, status.result.options[0].check);
  const phone = loadTsModule("lib/assistant/phoneCommand.ts"); assert.equal(phone.isPhoneCommandAction("variation_ebay_action"), false);
  const ui = component("components/EbayDraftPreview.js"); const preview = renderToStaticMarkup(React.createElement(ui.EbayVariationPreview, { data: post.result.preview, onPost: () => "" })); assert.match(preview, /Post to eBay/); assert.doesNotMatch(preview, /<button[^>]*>Confirm<\/button>/);
  const manage = renderToStaticMarkup(React.createElement(ui.EbayVariationManage, { data: { ...status.result, manageable: true }, onPullBack: () => "", onEdit: () => "", onRetryStock: () => "" })); assert.match(manage, /Retry stock link/); assert.match(manage, /Edit option/); assert.match(manage, /Pull back/);
  const command = fs.readFileSync(path.join(__dirname, "../components/CommandDesk.js"), "utf8"); assert.match(command, /variation_setup.*variation_review/); assert.match(command, /variation_ebay_action.*eBay variation listing/); assert.match(command, /I can't post or list anything from Command/);
  const bubble = fs.readFileSync(path.join(__dirname, "../components/BuddyBubble.js"), "utf8"); assert.match(bubble, /variation_ebay_action.*eBay variation listing/); assert.match(bubble, /!\["photo", "stack", "variation"\].includes\(card.type\)/);
});

test("the authenticated action route scopes access and gates/records only a new eBay post", async (t) => {
  const auth = require("../lib/requireSession"); let session = { tenantId: "t1" }; t.mock.method(auth, "requireSession", async (_req, res) => session || (res.status(401).json({ ok: false }), null));
  const { variationHandler } = loadTsModule("pages/api/intake/ebay-variation.ts"); const f = setup(); const trialCalls = [];
  const handler = variationHandler(f.deps, { gate: async (s) => { trialCalls.push(["gate", s.tenantId]); return true; }, record: async (s, ref) => { trialCalls.push(["record", s.tenantId, ref]); } });
  const call = async (method, body = {}, query = {}) => { const res = { headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(n) { this.statusCode = n; return this; }, json(j) { this.body = j; this.writableEnded = true; return this; } }; await handler({ method, body, query, headers: {} }, res); return res; };
  const checkValue = await check(f);
  assert.equal((await call("PUT")).statusCode, 405); assert.equal((await call("GET", {}, { groupId: "group-one", parentSku: "PARENT" })).statusCode, 400); assert.equal((await call("POST", { groupId: "group-one", id: "a", confirm: "CONFIRM" })).statusCode, 400);
  session = null; assert.equal((await call("GET", {}, { groupId: "group-one" })).statusCode, 401); session = { tenantId: "t1" };
  assert.equal((await call("GET", {}, { groupId: "missing" })).statusCode, 404); assert.equal((await call("POST", { groupId: "group-one", check: checkValue })).statusCode, 400); assert.deepEqual(trialCalls, []);
  const result = await call("POST", { groupId: "group-one", check: checkValue, confirm: "CONFIRM" }); assert.equal(result.statusCode, 200); assert.deepEqual(trialCalls, [["gate", "t1"], ["record", "t1", "9001"]]); assert.equal(f.ebayCalls.length, 1);
  assert.equal((await call("POST", { groupId: "group-one", check: checkValue, confirm: "CONFIRM" })).statusCode, 409); assert.equal(trialCalls.length, 2);
  const status = await call("GET", {}, { groupId: "group-one" }); assert.equal(status.statusCode, 200); assert.equal(status.body.live, true); assert.equal(status.headers["Cache-Control"], "private, no-store, max-age=0");
});

function fakeHttp({ offers = {}, group = null, bulk = null, publishError = null } = {}) {
  const calls = []; const offerRows = new Map(Object.entries(offers).map(([k, v]) => [k, structuredClone(v)])); let savedGroup = group ? structuredClone(group) : null;
  const response = (status, body = null) => ({ status, headers: new Map(), json: async () => body });
  const fetchImpl = async (url, options) => {
    const u = new URL(url); const route = decodeURIComponent(u.pathname.split("/sell/inventory/v1/")[1]); const method = options.method; const body = options.body ? JSON.parse(options.body) : null; calls.push({ route, method, body, headers: options.headers, query: u.searchParams });
    if (route === "offer" && method === "GET") { const sku = u.searchParams.get("sku"); return offerRows.has(sku) ? response(200, { offers: offerRows.get(sku) }) : response(404, { errors: [{ errorId: 25713 }] }); }
    if (route.startsWith("inventory_item/") && method === "PUT") return response(204);
    if (route.startsWith("inventory_item_group/") && method === "GET") return savedGroup ? response(200, savedGroup) : response(404, {});
    if (route.startsWith("inventory_item_group/") && method === "PUT") { savedGroup = body; return response(204); }
    if (route === "offer" && method === "POST") { const id = `offer-${body.sku}`; offerRows.set(body.sku, [{ offerId: id, status: "UNPUBLISHED", sku: body.sku }]); return response(201, { offerId: id }); }
    if (route.startsWith("offer/") && method === "PUT") return response(204);
    if (route === "offer/publish_by_inventory_item_group") { for (const [sku, rows] of offerRows) for (const row of rows) { row.status = "PUBLISHED"; row.listing = { listingId: "9001" }; } return publishError ? response(publishError, { errors: [{ message: "temporary" }] }) : response(200, { listingId: "9001" }); }
    if (route === "offer/withdraw_by_inventory_item_group") return response(204);
    if (route === "bulk_update_price_quantity") return response(200, bulk || { responses: [{ sku: body.requests[0].sku, offerId: body.requests[0].offers[0].offerId, statusCode: 200 }] });
    throw new Error(`Unexpected fake eBay request: ${method} ${route}`);
  };
  return { calls, offerRows, get group() { return savedGroup; }, fetchImpl };
}

async function payload() { return (await draft.dryRunEbayVariationDraft({ group: group(), items: items(), tenantId: "t1" }, fakeReads().client)).send; }
const liveOffer = (sku) => ({ sku, offerId: `offer-${sku}`, status: "PUBLISHED", listing: { listingId: "9001" } });

test("Inventory API posts and publishes a group once, reuses published offers and verifies duplicate group membership", async () => {
  const http = fakeHttp(); const client = new EbayInventoryGroupClient({ base: "https://ebay.test", token: async (tenant) => { assert.equal(tenant, "t1"); return "fake"; }, fetchImpl: http.fetchImpl }); const send = await payload();
  const posted = await client.post("t1", send); assert.equal(posted.listingId, "9001"); assert.equal(posted.reused, false); assert.deepEqual(posted.offerIds, { "IN-A": "offer-IN-A", "IN-B": "offer-IN-B" });
  assert.deepEqual(http.calls.filter((c) => c.method !== "GET").map((c) => [c.method, c.route]), [["PUT", "inventory_item/IN-A"], ["PUT", "inventory_item/IN-B"], ["PUT", `inventory_item_group/${send.groupKey}`], ["POST", "offer"], ["POST", "offer"], ["POST", "offer/publish_by_inventory_item_group"]]);
  assert.equal(http.calls.find((c) => c.route === "offer" && c.method === "POST").headers["Content-Language"], "en-US");
  assert.deepEqual(http.calls.find((c) => c.route === "offer/publish_by_inventory_item_group").body, { inventoryItemGroupKey: send.groupKey, marketplaceId: "EBAY_US" });
  const writes = http.calls.filter((c) => c.method !== "GET").length; const again = await client.post("t1", send); assert.equal(again.listingId, "9001"); assert.equal(again.reused, true); assert.equal(http.calls.filter((c) => c.method !== "GET").length, writes);
  const partial = fakeHttp({ offers: { "IN-A": [liveOffer("IN-A")] } }); const partialClient = new EbayInventoryGroupClient({ base: "https://ebay.test", token: async () => "fake", fetchImpl: partial.fetchImpl }); await assert.rejects(partialClient.post("t1", send), /Some options already/); assert.equal(partial.calls.some((c) => c.method !== "GET"), false);
  const mismatched = fakeHttp({ offers: { "IN-A": [liveOffer("IN-A")], "IN-B": [liveOffer("IN-B")] }, group: { inventoryItemGroupKey: send.groupKey, variantSKUs: ["IN-A", "DIFFERENT"] } }); const mismatchClient = new EbayInventoryGroupClient({ base: "https://ebay.test", token: async () => "fake", fetchImpl: mismatched.fetchImpl }); await assert.rejects(mismatchClient.post("t1", send), /different eBay listing/); assert.equal(mismatched.calls.some((c) => c.method !== "GET"), false);
});

test("Inventory API option edit and withdrawal are scoped and ambiguous eBay responses are not reported as success", async () => {
  const send = await payload(); const http = fakeHttp({ offers: { "IN-A": [liveOffer("IN-A")], "IN-B": [liveOffer("IN-B")] } }); const client = new EbayInventoryGroupClient({ base: "https://ebay.test", token: async () => "fake", fetchImpl: http.fetchImpl });
  const edited = await client.edit("t1", send.groupKey, "9001", "IN-B", { price: "11.25", quantity: 0 }); assert.equal(edited.updated, true); const bulk = http.calls.find((c) => c.route === "bulk_update_price_quantity"); assert.deepEqual(bulk.body, { requests: [{ sku: "IN-B", offers: [{ offerId: "offer-IN-B", price: { value: "11.25", currency: "USD" }, availableQuantity: 0 }], shipToLocationAvailability: { quantity: 0 } }] });
  await assert.rejects(client.edit("t1", send.groupKey, "other", "IN-B", { price: "11.25" }), /not live on this eBay listing/);
  const ended = await client.withdraw("t1", send.groupKey, ["IN-A", "IN-B"], "9001"); assert.equal(ended.ended, true); assert.deepEqual(http.calls.find((c) => c.route === "offer/withdraw_by_inventory_item_group").body, { inventoryItemGroupKey: send.groupKey, marketplaceId: "EBAY_US" });
  const bad = fakeHttp({ offers: { "IN-A": [liveOffer("IN-A")] }, bulk: { responses: [{ sku: "IN-A", statusCode: 400, errors: [{ longMessage: "bad option" }] }] } }); const badClient = new EbayInventoryGroupClient({ base: "https://ebay.test", token: async () => "fake", fetchImpl: bad.fetchImpl }); await assert.rejects(badClient.edit("t1", send.groupKey, "9001", "IN-A", { quantity: 1 }), /did not take/);
  const recovery = fakeHttp({ publishError: 503 }); const recoveryClient = new EbayInventoryGroupClient({ base: "https://ebay.test", token: async () => "fake", fetchImpl: recovery.fetchImpl }); const recovered = await recoveryClient.post("t1", send); assert.equal(recovered.reused, true); assert.equal(recovered.listingId, "9001"); assert.equal(recovery.calls.filter((c) => c.route === "offer/publish_by_inventory_item_group").length, 1);
});

test("Buddy confirmation dispatches linkStock without reposting and guards live group split/remove directly", async (t) => {
  const auth = require("../lib/requireSession"); t.mock.method(auth, "requireSession", async () => ({ tenantId: "t1" }));
  const activity = require("../lib/buddy/loungeActivity"); t.mock.method(activity, "postLoungeActivity", async () => {});
  const trial = require("../lib/trial/trialGate"); const trialCalls = []; t.mock.method(trial, "gateTrialAction", async () => { trialCalls.push("gate"); return true; }); t.mock.method(trial, "recordTrialAction", async () => { trialCalls.push("record"); });
  const serviceCalls = []; t.mock.method(service, "variationStatus", async () => ({ status: 200, body: { ok: true, listing: { id: "9001", inStock: false } } })); t.mock.method(service, "actOnEbayVariation", async (tenant, input) => { serviceCalls.push([tenant, input]); return { status: 200, body: { ok: true, message: "Stock linked." } }; });
  const groups = loadTsModule("lib/intake/groupDrafts.ts"); t.mock.method(groups, "getGroupDraftByKey", (tenant, key) => tenant === "t1" && key === "pick:hand-chosen" ? group({ ebayListing: LISTING }) : null); t.mock.method(groups, "removeVariation", () => { throw new Error("must not remove"); }); t.mock.method(groups, "markSplitToSolo", () => { throw new Error("must not split"); });
  const handler = loadTsModule("pages/api/buddy/confirm.ts").default;
  const call = async (action) => { const res = { setHeader() {}, status(n) { this.statusCode = n; return this; }, json(j) { this.body = j; return this; } }; await handler({ method: "POST", body: { action }, headers: {} }, res); return res; };
  const retry = await call({ type: "variation_ebay_action", operation: "linkStock", groupId: "group-one", check: "listing-check" }); assert.equal(retry.statusCode, 200); assert.equal(serviceCalls[0][0], "t1"); assert.equal(serviceCalls[0][1].operation, "linkStock"); assert.equal(serviceCalls[0][1].confirm, "CONFIRM"); assert.deepEqual(trialCalls, []);
  for (const operation of ["removeVariation", "splitToSolo", "editPrice"]) { const denied = await call({ type: "group_draft_edit", target: "group_draft", operation, groupKey: "pick:hand-chosen", itemId: "a", price: 15 }); assert.equal(denied.statusCode, 409); assert.equal(denied.body.ok, false); }
});

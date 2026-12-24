"use strict";
// Fake-client tests for Step 2 items 1–4 Buddy tools:
//   1. Add photos to a draft (/api/intake, /api/intake/bulk, /api/uploads/image, /api/stock photo)
//   2. Edit title, price, and item specifics (/api/stock update, /api/intake/matches)
//   3. Group named items by hand only when Joshua names them (/api/intake/combine, /api/intake/group-drafts, /api/listings/variation-drafts)
//   4. Approve a draft (/api/stock approve, /api/intake/decide, /api/intake/group-drafts approve)
//
// Zero real network calls, zero real Supabase calls: in-memory fakes and temp files only.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { loadTsModule } = require("../scripts/helpers/load-ts");

const auth = require("../lib/requireSession");
const inventory = require("../lib/supabaseInventory");
const storage = require("../lib/supabaseStorage");
const itemPriceSearch = require("../lib/itemPriceSearch");
const variationDrafts = require("../lib/variationDrafts");
const tools = loadTsModule("lib/buddy/tools.ts");

// Minimal valid 1x1 JPEG-like base64 bytes for upload tests.
const SAMPLE_B64 = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]).toString("base64");
const SAMPLE_DATA_URL = `data:image/jpeg;base64,${SAMPLE_B64}`;

const makeLounge = (id, over = {}, fields = {}) => ({
  id,
  tenantId: "t1",
  photos: ["https://img.test/1.jpg"],
  stage: "review",
  status: "needs_ok",
  draft: {
    title: "Hot Wheels Red Camaro",
    description: "Clean loose diecast car.",
    condition: "used",
    category: "Diecast Cars",
    ebayCategoryId: "333",
    specifics: { Brand: "Hot Wheels" },
    ...fields,
  },
  price: { suggested: 9.5, basis: "real-data", note: "median" },
  sku: null,
  log: [],
  error: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  ...over,
});

const makeStock = (sku, over = {}) => ({
  sku,
  tenant_id: "t1",
  title: "Vintage Brass Lamp",
  price: 25,
  quantity: 1,
  condition: "Used",
  location: "Shelf A",
  description: "Tested and working.",
  image_url: "https://img.test/lamp-1.jpg",
  image_urls: ["https://img.test/lamp-1.jpg"],
  status: "draft",
  source: "manual",
  approved_at: null,
  updated_at: "2026-01-01T00:00:00.000Z",
  ...over,
});

function createFakeVariationDb() {
  const rows = new Map();
  return {
    rows,
    async find(sku) {
      return rows.get(sku) || null;
    },
    async upsert(row) {
      rows.set(row.sku, { ...(rows.get(row.sku) || {}), ...row });
      return row.sku;
    },
    async listChildren(parentSku) {
      return [...rows.values()]
        .filter((r) => r.parent_sku === parentSku)
        .sort((a, b) => (a.variation_position ?? 0) - (b.variation_position ?? 0));
    },
    async listShells() {
      return [...rows.values()].filter((r) => r.listing_config && r.listing_config.kind);
    },
    async remove(sku) {
      rows.delete(sku);
    },
  };
}

function loadConfirmHandler() {
  const confirmPath = require.resolve("../pages/api/buddy/confirm.ts");
  delete require.cache[confirmPath];
  const handler = require(confirmPath).default;
  return async (body) => {
    const res = {
      statusCode: 200,
      setHeader() {},
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(payload) {
        this.body = payload;
        return this;
      },
    };
    await handler({ method: "POST", body, headers: {} }, res);
    return res;
  };
}

test("Item 1: propose_add_draft_photos waits for Confirm and covers stock photos, uploads, Lounge draft, intake, and bulk", async (t) => {
  const prevEnv = { ...process.env };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "buddy-step2-photos-"));
  t.after(() => {
    process.env = prevEnv;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  process.env.INTAKE_FILE = path.join(dir, "intake-items.json");

  const stockRows = new Map([
    ["IH-1", makeStock("IH-1", { approved_at: "2026-01-02T00:00:00.000Z" })],
    ["IH-LIVE", makeStock("IH-LIVE", { status: "active" })],
    ["IH-ZARD", makeStock("IH-ZARD", { title: "Pokemon Base Set 2 Charizard 4/130 Holo" })],
  ]);
  const store = loadTsModule("lib/intake/store.ts");
  fs.writeFileSync(process.env.INTAKE_FILE, JSON.stringify([makeLounge("l-1")]));

  let uploadCalls = 0;
  t.mock.method(auth, "requireSession", async () => ({ tenantId: "t1", userId: "u1" }));
  t.mock.method(auth, "requireOwnerSession", async () => ({ tenantId: "t1", userId: "u1", owner: true }));
  t.mock.method(storage, "uploadPublicImage", async (_buf, name) => {
    uploadCalls += 1;
    return `https://cdn.test/uploads/${uploadCalls}-${name}`;
  });
  t.mock.method(inventory, "getStockItem", async (_t, sku) => stockRows.get(sku) || null);
  t.mock.method(inventory, "updateStockItem", async (_t, sku, changes) => {
    const next = { ...stockRows.get(sku), ...changes, updated_at: "2026-01-03T00:00:00.000Z" };
    stockRows.set(sku, next);
    return next;
  });

  const deps = {
    listProducts: async () => [...stockRows.values()],
    listOrders: async () => [],
    listLoungeItems: async () => store.listItems("t1"),
  };

  // Listed stock item and Base Set 2 Charizard 4/130 are refused before any Confirm card.
  const listedRefused = await tools.runTool("propose_add_draft_photos", { sku: "IH-LIVE", photos: ["https://img.test/2.jpg"] }, deps);
  assert.equal(listedRefused.action, undefined);
  assert.match(listedRefused.result.error, /selling site/i);

  const zardRefused = await tools.runTool("propose_add_draft_photos", { sku: "IH-ZARD", photos: ["https://img.test/2.jpg"] }, deps);
  assert.equal(zardRefused.action, undefined);
  assert.match(zardRefused.result.error, /can't be listed/i);

  // Propose adding an uploaded data URL photo to stock draft IH-1 -> zero uploads before Confirm!
  const stockProp = await tools.runTool(
    "propose_add_draft_photos",
    { sku: "IH-1", photoDataUrl: SAMPLE_DATA_URL, replace: false },
    deps,
  );
  assert.equal(stockProp.action.type, "add_draft_photos");
  assert.equal(stockProp.action.target, "stock");
  assert.equal(uploadCalls, 0, "must not upload before Confirm");
  assert.equal(stockRows.get("IH-1").image_urls.length, 1, "must not mutate stock before Confirm");

  // Reload stockActions cleanly so it uses mocked storage/inventory, then confirm!
  delete require.cache[require.resolve("../lib/stockActions")];
  const invokeConfirm = loadConfirmHandler();
  const stockConfirmed = await invokeConfirm({ action: stockProp.action });
  assert.equal(stockConfirmed.statusCode, 200);
  assert.equal(stockConfirmed.body.ok, true);
  assert.equal(uploadCalls, 1);
  assert.equal(stockRows.get("IH-1").image_urls.length, 2);
  assert.equal(stockRows.get("IH-1").approved_at, null, "adding a photo sends ready draft back for review");

  // Propose adding an https photo to an existing Lounge draft -> Confirm appends it
  const loungeProp = await tools.runTool(
    "propose_add_draft_photos",
    { intakeId: "l-1", photos: ["https://img.test/2.jpg"] },
    deps,
  );
  assert.equal(loungeProp.action.target, "lounge_draft");
  assert.equal(store.getItem("t1", "l-1").photos.length, 1, "must not mutate Lounge before Confirm");
  const loungeConfirmed = await invokeConfirm({ action: loungeProp.action });
  assert.equal(loungeConfirmed.statusCode, 200);
  assert.deepEqual(store.getItem("t1", "l-1").photos, ["https://img.test/1.jpg", "https://img.test/2.jpg"]);

  // Propose queuing a new Lounge photo item (/api/intake) and bulk photoSets (/api/intake/bulk)
  const newProp = await tools.runTool(
    "propose_add_draft_photos",
    { imageBase64: SAMPLE_B64, imageMediaType: "image/jpeg", imageFilename: "mug.jpg" },
    deps,
  );
  assert.equal(newProp.action.target, "intake_new");
  assert.equal(store.listItems("t1").length, 1, "must not create Lounge item before Confirm");
  const newConfirmed = await invokeConfirm({ action: newProp.action });
  assert.equal(newConfirmed.statusCode, 200);
  assert.equal(store.listItems("t1").length, 2);
  assert.equal(uploadCalls, 2);

  const bulkProp = await tools.runTool(
    "propose_add_draft_photos",
    { photoSets: [{ photos: ["https://img.test/a.jpg"] }, { photos: ["https://img.test/b.jpg", "https://img.test/c.jpg"] }] },
    deps,
  );
  assert.equal(bulkProp.action.target, "intake_bulk");
  assert.equal(store.listItems("t1").length, 2, "must not bulk-add before Confirm");
  const bulkConfirmed = await invokeConfirm({ action: bulkProp.action });
  assert.equal(bulkConfirmed.statusCode, 200);
  assert.equal(bulkConfirmed.body.queued, 2);
  assert.equal(store.listItems("t1").length, 4);
});

test("Item 2: draft_ebay_matches & propose_draft_edit keep prices suggest-never-set, wait for Confirm, and block Charizard 4/130", async (t) => {
  const prevEnv = { ...process.env };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "buddy-step2-edit-"));
  t.after(() => {
    process.env = prevEnv;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  process.env.INTAKE_FILE = path.join(dir, "intake-items.json");

  const stockRows = new Map([["IH-2", makeStock("IH-2", { price: 20 })]]);
  const store = loadTsModule("lib/intake/store.ts");
  fs.writeFileSync(process.env.INTAKE_FILE, JSON.stringify([makeLounge("l-2", { price: null, manualPrice: null })]));

  t.mock.method(auth, "requireSession", async () => ({ tenantId: "t1", userId: "u1" }));
  t.mock.method(auth, "requireOwnerSession", async () => ({ tenantId: "t1", userId: "u1", owner: true }));
  t.mock.method(inventory, "getStockItem", async (_t, sku) => stockRows.get(sku) || null);
  t.mock.method(inventory, "updateStockItem", async (_t, sku, changes) => {
    const next = { ...stockRows.get(sku), ...changes, updated_at: "2026-01-03T00:00:00.000Z" };
    stockRows.set(sku, next);
    return next;
  });
  t.mock.method(itemPriceSearch, "ebayItemSetup", async () => ({
    title: "Hot Wheels Redline Custom Camaro 1968",
    category: "Diecast & Toy Vehicles",
    categoryId: "180506",
    condition: "Used",
    brand: "Hot Wheels",
    specifics: { Brand: "Hot Wheels", Scale: "1:64", Color: "Red" },
  }));

  const deps = {
    listProducts: async () => [...stockRows.values()],
    listOrders: async () => [],
    listLoungeItems: async () => store.listItems("t1"),
    findEbayMatches: async () => [
      {
        itemId: "v1|123456|0",
        title: "Hot Wheels Redline Custom Camaro 1968",
        price: 74.99,
        seller: "diecast_pro",
        condition: "Used",
        category: "Diecast & Toy Vehicles",
        categoryId: "180506",
        url: "https://www.ebay.com/itm/123456",
      },
    ],
    fetchEbayItemSetup: async () => ({
      title: "Hot Wheels Redline Custom Camaro 1968",
      category: "Diecast & Toy Vehicles",
      categoryId: "180506",
      condition: "Used",
      brand: "Hot Wheels",
      specifics: { Brand: "Hot Wheels", Scale: "1:64", Color: "Red" },
    }),
  };

  // Read-only match lookup returns askingPriceSuggestion and never mutates anything.
  const matchLookup = await tools.runTool("draft_ebay_matches", { id: "l-2" }, deps);
  assert.equal(matchLookup.action, undefined);
  assert.equal(matchLookup.result.matches[0].askingPriceSuggestion, 74.99);
  assert.match(matchLookup.result.note, /suggestions only/i);

  // Prices suggest-never-set: attempting to set a price sourced from comps/match/AI is refused.
  const autoPriceRefused = await tools.runTool(
    "propose_draft_edit",
    { sku: "IH-2", price: 74.99, priceSource: "match" },
    deps,
  );
  assert.equal(autoPriceRefused.action, undefined);
  assert.match(autoPriceRefused.result.error, /suggestions only/i);

  // Applying an eBay match setup copies title/category/condition/specifics ONLY — never photos, seller description, or price!
  const matchProp = await tools.runTool(
    "propose_draft_edit",
    {
      intakeId: "l-2",
      matchItemId: "v1|123456|0",
      match: { url: "https://www.ebay.com/itm/123456", price: 74.99 },
    },
    deps,
  );
  assert.equal(matchProp.action.type, "draft_edit");
  assert.equal(matchProp.result.priceSet, false);
  assert.equal(store.getItem("t1", "l-2").draft.title, "Hot Wheels Red Camaro", "must not mutate before Confirm");

  delete require.cache[require.resolve("../lib/stockActions")];
  const invokeConfirm = loadConfirmHandler();
  const matchConfirmed = await invokeConfirm({ action: matchProp.action });
  assert.equal(matchConfirmed.statusCode, 200);
  const updatedLounge = store.getItem("t1", "l-2");
  assert.equal(updatedLounge.draft.title, "Hot Wheels Redline Custom Camaro 1968");
  assert.equal(updatedLounge.draft.specifics.Scale, "1:64");
  assert.equal(updatedLounge.manualPrice, null, "match setup must never set price");
  assert.equal(updatedLounge.price, null, "match setup must never set price");
  assert.deepEqual(updatedLounge.photos, ["https://img.test/1.jpg"], "match setup must never overwrite photos");

  // Direct Lounge edit with Joshua's explicit title + specifics + price waits for Confirm
  const loungeEditProp = await tools.runTool(
    "propose_draft_edit",
    { intakeId: "l-2", title: "Hot Wheels Redline Camaro", specifics: { Year: "1968" }, price: 32.5 },
    deps,
  );
  assert.equal(loungeEditProp.action.type, "draft_edit");
  const loungeEditConfirmed = await invokeConfirm({ action: loungeEditProp.action });
  assert.equal(loungeEditConfirmed.statusCode, 200);
  assert.equal(store.getItem("t1", "l-2").manualPrice, 32.5);
  assert.equal(store.getItem("t1", "l-2").draft.specifics.Year, "1968");

  // Stock draft edit waits for Confirm, applies via stockActions.act
  const stockEditProp = await tools.runTool(
    "propose_draft_edit",
    { sku: "IH-2", title: "Solid Brass Table Lamp", condition: "Very Good", price: 39.99 },
    deps,
  );
  assert.equal(stockEditProp.action.type, "draft_edit");
  assert.equal(stockRows.get("IH-2").title, "Vintage Brass Lamp", "must not mutate stock before Confirm");
  const stockEditConfirmed = await invokeConfirm({ action: stockEditProp.action });
  assert.equal(stockEditConfirmed.statusCode, 200);
  assert.equal(stockRows.get("IH-2").title, "Solid Brass Table Lamp");
  assert.equal(stockRows.get("IH-2").price, 39.99);

  // Base Set 2 Charizard 4/130 cannot be written via draft edit (proposal AND direct Confirm both block)
  const zardProp = await tools.runTool(
    "propose_draft_edit",
    { sku: "IH-2", title: "Base Set 2 Charizard 4/130 Holo" },
    deps,
  );
  assert.equal(zardProp.action, undefined);
  const zardDirectConfirm = await invokeConfirm({
    action: { type: "draft_edit", target: "stock", sku: "IH-2", fields: { title: "Charizard Base Set 2" } },
  });
  assert.equal(zardDirectConfirm.statusCode, 403);
});

test("Item 3: propose_group_variation NEVER auto-groups, groups only named items after Confirm, keeps prices blank unless given, and blocks Charizard 4/130", async (t) => {
  const prevEnv = { ...process.env };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "buddy-step2-group-"));
  t.after(() => {
    process.env = prevEnv;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  process.env.INTAKE_FILE = path.join(dir, "intake-items.json");

  const store = loadTsModule("lib/intake/store.ts");
  const groupStore = loadTsModule("lib/intake/groupDrafts.ts");
  fs.writeFileSync(
    process.env.INTAKE_FILE,
    JSON.stringify([
      makeLounge("car-1", {}, { title: "Hot Wheels Camaro Red" }),
      makeLounge("car-2", {}, { title: "Hot Wheels Mustang Blue" }),
      makeLounge("zard-1", {}, { title: "Pokemon Charizard 4/130 Holo" }),
    ]),
  );

  const stockItems = [
    makeStock("SKU-A", { title: "Vanilla Body Lotion", price: 12 }),
    makeStock("SKU-B", { title: "Lavender Body Wash", price: 10 }),
    makeStock("SKU-LIVE", { title: "Published Item", status: "active" }),
    makeStock("SKU-ZARD", { title: "Pokemon Base Set 2 Charizard 4/130" }),
  ];
  const fakeVarDb = createFakeVariationDb();

  t.mock.method(auth, "requireSession", async () => ({ tenantId: "t1", userId: "u1" }));
  t.mock.method(variationDrafts, "createDraftsDb", () => fakeVarDb);

  const deps = {
    listProducts: async () => stockItems,
    listOrders: async () => [],
    listLoungeItems: async () => store.listItems("t1"),
    listGroupDrafts: async () => groupStore.listGroupDrafts("t1"),
    listVariationDrafts: async () => variationDrafts.listDrafts(fakeVarDb, "t1"),
    loadVariationDraft: async (parentSku) => variationDrafts.loadDraft(fakeVarDb, parentSku),
  };

  // NEVER auto-group: auto flags, empty args, or < 2 distinct items must be refused.
  for (const badArgs of [
    { auto: true, intakeIds: ["car-1", "car-2"] },
    { autoGroup: true },
    { all: true },
    { intakeIds: ["car-1"] },
    { intakeIds: ["car-1", "car-1"] },
    { skus: ["SKU-A"], title: "Only One" },
    {},
  ]) {
    const refused = await tools.runTool("propose_group_variation", badArgs, deps);
    assert.equal(refused.action, undefined, `must refuse auto/under-specified args: ${JSON.stringify(badArgs)}`);
  }

  // Base Set 2 Charizard 4/130 can NEVER be grouped into Lounge or stock variation drafts.
  const zardLoungeGroup = await tools.runTool("propose_group_variation", { intakeIds: ["car-1", "zard-1"] }, deps);
  assert.equal(zardLoungeGroup.action, undefined);
  assert.match(zardLoungeGroup.result.error, /can't be listed/i);

  const zardStockGroup = await tools.runTool(
    "propose_group_variation",
    { skus: ["SKU-A", "SKU-ZARD"], title: "Mixed Cards" },
    deps,
  );
  assert.equal(zardStockGroup.action, undefined);

  // Published stock SKU cannot be grouped into a variation draft.
  const pubRefused = await tools.runTool(
    "propose_group_variation",
    { skus: ["SKU-A", "SKU-LIVE"], title: "Bad Mix" },
    deps,
  );
  assert.equal(pubRefused.action, undefined);

  // Named Lounge items -> proposal waits for Confirm, then creates ONE private group draft.
  const loungeGroupProp = await tools.runTool(
    "propose_group_variation",
    { intakeIds: ["car-1", "car-2"], title: "Hot Wheels Pick Your Car" },
    deps,
  );
  assert.equal(loungeGroupProp.action.type, "combine_lounge_group");
  assert.equal(groupStore.listGroupDrafts("t1").length, 0, "must not group before Confirm");

  const invokeConfirm = loadConfirmHandler();
  const loungeGroupConfirmed = await invokeConfirm({ action: loungeGroupProp.action });
  assert.equal(loungeGroupConfirmed.statusCode, 200);
  const createdGroup = groupStore.listGroupDrafts("t1")[0];
  assert.equal(createdGroup.title, "Hot Wheels Pick Your Car");
  assert.equal(createdGroup.variations.length, 2);

  // Edit group draft via propose_variation_draft_edit (title + location + splitToSolo) -> waits for Confirm
  const renameProp = await tools.runTool(
    "propose_variation_draft_edit",
    { groupId: createdGroup.id, operation: "editTitle", title: "Hot Wheels Muscle Cars Pick One" },
    deps,
  );
  assert.equal(renameProp.action.type, "group_draft_edit");
  const renameConfirmed = await invokeConfirm({ action: renameProp.action });
  assert.equal(renameConfirmed.statusCode, 200);
  assert.equal(groupStore.getGroupDraft("t1", createdGroup.id).title, "Hot Wheels Muscle Cars Pick One");

  // Named stock SKUs -> saves private variation draft via /api/listings/variation-drafts engine, leaving prices null (suggest-never-set)
  const stockVarProp = await tools.runTool(
    "propose_group_variation",
    { skus: ["SKU-A", "SKU-B"], title: "Bath & Body Works Pick Your Bottle" },
    deps,
  );
  assert.equal(stockVarProp.action.type, "save_variation_draft");
  assert.equal(stockVarProp.action.variations[0].price, null, "must not auto-set variation prices");
  assert.equal(fakeVarDb.rows.size, 0, "must not save variation draft before Confirm");

  const stockVarConfirmed = await invokeConfirm({ action: stockVarProp.action });
  assert.equal(stockVarConfirmed.statusCode, 200);
  const parentSku = stockVarConfirmed.body.parent_sku;
  assert.ok(parentSku);

  // Read-only variation_drafts_list shows both group drafts and saved variation drafts
  const listed = await tools.runTool("variation_drafts_list", {}, deps);
  assert.equal(listed.action, undefined);
  assert.equal(listed.result.groupDrafts.length, 1);
  assert.equal(listed.result.variationDrafts.length, 1);

  // Delete unpublished variation draft waits for Confirm and is blocked on phone commandMode
  const delProp = await tools.runTool(
    "propose_variation_draft_edit",
    { operation: "deleteVariationDraft", parentSku },
    deps,
  );
  assert.equal(delProp.action.type, "group_draft_edit");
  const phoneBlocked = await invokeConfirm({ commandMode: true, action: delProp.action });
  assert.equal(phoneBlocked.statusCode, 403);
  const delConfirmed = await invokeConfirm({ action: delProp.action });
  assert.equal(delConfirmed.statusCode, 200);
  assert.equal(fakeVarDb.rows.size, 0);
});

test("Item 4: propose_approve_draft approves stock, Lounge group, and Lounge solo drafts after Confirm, never posts live, and blocks Charizard 4/130", async (t) => {
  const prevEnv = { ...process.env };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "buddy-step2-approve-"));
  t.after(() => {
    process.env = prevEnv;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  process.env.INTAKE_FILE = path.join(dir, "intake-items.json");

  const store = loadTsModule("lib/intake/store.ts");
  const groupStore = loadTsModule("lib/intake/groupDrafts.ts");
  const combine = loadTsModule("lib/intake/combine.ts");

  fs.writeFileSync(
    process.env.INTAKE_FILE,
    JSON.stringify([
      makeLounge("ok-1", { status: "needs_ok", stage: "review" }, { title: "Matchbox Fire Truck" }),
      makeLounge("ok-2", { status: "needs_ok", stage: "review" }, { title: "Matchbox Police Car" }),
      makeLounge("zard-lounge", { status: "needs_ok", stage: "review" }, { title: "Base Set 2 Charizard 4/130 Holo" }),
    ]),
  );
  const combined = combine.combineItems("t1", ["ok-1", "ok-2"]);
  assert.equal(combined.ok, true);
  const groupId = combined.draft.id;

  const stockRows = new Map([
    ["IH-READY-WAIT", makeStock("IH-READY-WAIT")],
    ["IH-INCOMPLETE", makeStock("IH-INCOMPLETE", { price: 0, image_url: null, image_urls: null })],
    ["IH-ZARD", makeStock("IH-ZARD", { title: "Charizard Base Set 2 Holo" })],
  ]);

  t.mock.method(auth, "requireSession", async () => ({ tenantId: "t1", userId: "u1" }));
  t.mock.method(auth, "requireOwnerSession", async () => ({ tenantId: "t1", userId: "u1", owner: true }));
  t.mock.method(inventory, "getStockItem", async (_t, sku) => stockRows.get(sku) || null);
  t.mock.method(inventory, "updateStockItem", async (_t, sku, changes) => {
    const next = { ...stockRows.get(sku), ...changes, updated_at: "2026-01-03T00:00:00.000Z" };
    stockRows.set(sku, next);
    return next;
  });

  const deps = {
    listProducts: async () => [...stockRows.values()],
    listOrders: async () => [],
    listLoungeItems: async () => store.listItems("t1"),
    listGroupDrafts: async () => groupStore.listGroupDrafts("t1"),
  };

  // Incomplete stock draft cannot be approved and names missing fields.
  const incomplete = await tools.runTool("propose_approve_draft", { sku: "IH-INCOMPLETE" }, deps);
  assert.equal(incomplete.action, undefined);
  assert.match(incomplete.result.error, /Still needs/);

  // Base Set 2 Charizard 4/130 can NEVER be approved in stock or Lounge.
  const zardStock = await tools.runTool("propose_approve_draft", { sku: "IH-ZARD" }, deps);
  assert.equal(zardStock.action, undefined);
  const zardLounge = await tools.runTool("propose_approve_draft", { intakeId: "zard-lounge" }, deps);
  assert.equal(zardLounge.action, undefined);

  delete require.cache[require.resolve("../lib/stockActions")];
  const invokeConfirm = loadConfirmHandler();

  // Direct forged Confirm for Charizard stock approval returns 403.
  const forgedZard = await invokeConfirm({
    action: { type: "approve_draft", target: "stock", operation: "approve", sku: "IH-ZARD", title: "Charizard" },
  });
  assert.equal(forgedZard.statusCode, 403);
  assert.equal(stockRows.get("IH-ZARD").approved_at, null);

  // Approve stock draft -> Confirm marks approved_at (status remains 'draft', never posted!)
  const stockAppProp = await tools.runTool("propose_approve_draft", { sku: "IH-READY-WAIT" }, deps);
  assert.equal(stockAppProp.action.type, "approve_draft");
  assert.equal(stockRows.get("IH-READY-WAIT").approved_at, null, "must not approve before Confirm");
  const stockAppConfirmed = await invokeConfirm({ action: stockAppProp.action });
  assert.equal(stockAppConfirmed.statusCode, 200);
  assert.ok(stockRows.get("IH-READY-WAIT").approved_at);
  assert.equal(stockRows.get("IH-READY-WAIT").status, "draft", "approving never posts live");

  // Approve Lounge group draft -> Confirm marks status 'ready' (never posted!)
  const groupAppProp = await tools.runTool("propose_approve_draft", { groupId }, deps);
  assert.equal(groupAppProp.action.type, "approve_draft");
  assert.equal(groupStore.getGroupDraft("t1", groupId).status, "draft", "must not approve before Confirm");
  const groupAppConfirmed = await invokeConfirm({ action: groupAppProp.action });
  assert.equal(groupAppConfirmed.statusCode, 200);
  assert.equal(groupStore.getGroupDraft("t1", groupId).status, "ready");

  // Approve Lounge solo draft -> delegates to lounge_action Confirm card -> marks 'approved' (never posted!)
  const soloAppProp = await tools.runTool("propose_approve_draft", { intakeId: "ok-1" }, deps);
  assert.equal(soloAppProp.action.type, "lounge_action");
  assert.equal(store.getItem("t1", "ok-1").status, "needs_ok", "must not approve before Confirm");
  const soloAppConfirmed = await invokeConfirm({ action: soloAppProp.action });
  assert.equal(soloAppConfirmed.statusCode, 200);
  assert.equal(store.getItem("t1", "ok-1").status, "approved");
});

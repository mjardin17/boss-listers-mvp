"use strict";
// scripts/test-lots.js
// Lots Step 1: ONE private lot draft = one price for everything together.
//   lib/lots.js        — tenant-scoped lot store (title, price, member item ids, group photo)
//   lot_create tool    — Confirm card shows title, price, members, quantities, photo order
//   lot_edit tool      — add/remove member, change price/title/group photo, undo (Confirm card)
// Nothing is listed, synced or posted here; posting stays behind PUBLISH_LIVE + Josh's Approve.

process.env.LOTS_FILE = require("node:path").join(require("node:fs").mkdtempSync(require("node:path").join(require("node:os").tmpdir(), "bl-lots-")), "lots.json");

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { loadTsModule } = require("./helpers/load-ts");
const lots = require("../lib/lots");
const tools = loadTsModule("lib/buddy/tools.ts");

const TENANT = "tenant-lot-test";
const INVENTORY = [
  { sku: "CAR-1", title: "2024 Mainline '65 Mustang fastback", price: 9, quantity: 3, status: "active", image_url: "https://cdn.example/car1.jpg", image_urls: ["https://cdn.example/car1b.jpg"] },
  { sku: "CAR-2", title: "2024 Mainline '67 Camaro ZL1", price: 9, quantity: 2, status: "active", image_url: "https://cdn.example/car2.jpg", image_urls: [] },
  { sku: "CAR-3", title: "2024 Mainline '68 Charger R/T", price: 12, quantity: 1, status: "active", image_url: "https://cdn.example/car3.jpg", image_urls: ["https://cdn.example/car3-back.jpg", "https://cdn.example/car3-box.jpg"] },
  { sku: "EMPTY-1", title: "Out of stock thing", price: 5, quantity: 0, status: "out_of_stock", image_url: "https://cdn.example/empty.jpg" },
];
const depsBase = { listProducts: async () => INVENTORY, listOrders: async () => [] };
const depsWithGetLot = { ...depsBase, getLot: async ({ lotId }) => lots.getLot(TENANT, lotId) };
const GROUP_PHOTO = "https://cdn.example/group-all-three.jpg";

function freshLot(overrides = {}) {
  const input = { title: "Lot of 3 muscle cars", price: 25, memberSkus: ["CAR-1", "CAR-2", "CAR-3"], groupPhotoUrl: GROUP_PHOTO, ...overrides };
  const out = lots.createLot(TENANT, input);
  assert.equal(out.ok, true);
  return out.lot;
}

// ---------- lib/lots.js ----------

test("validateLot: needs a title, a real price, 2+ clean member SKUs and an https group photo", () => {
  assert.equal(lots.validateLot({ title: "", price: 25, memberSkus: ["A-1", "B-2"], groupPhotoUrl: GROUP_PHOTO }).ok, false);
  assert.equal(lots.validateLot({ title: "x", price: 0, memberSkus: ["A-1", "B-2"], groupPhotoUrl: GROUP_PHOTO }).ok, false);
  assert.equal(lots.validateLot({ title: "x", price: 25, memberSkus: ["only-one"], groupPhotoUrl: GROUP_PHOTO }).ok, false);
  assert.equal(lots.validateLot({ title: "x".repeat(81), price: 25, memberSkus: ["A-1", "B-2"], groupPhotoUrl: GROUP_PHOTO }).ok, false);
  assert.equal(lots.validateLot({ title: "ok", price: 25, memberSkus: ["A-1", "A-1", "B-2"], groupPhotoUrl: "http://insecure.example/g.jpg" }).ok, false);
  const good = lots.validateLot({ title: "  Lot of cars  ", price: "25.50", memberSkus: ["A-1", "a-1".toUpperCase(), "B-2", "bad sku!", "C_3"], groupPhotoUrl: GROUP_PHOTO });
  assert.equal(good.ok, true);
  assert.deepEqual(good.value.memberSkus, ["A-1", "B-2", "C_3"]); // deduped, junk dropped
  assert.equal(good.value.price, 25.5);
});

test("create/list/get/update/undo: tenant-scoped, snapshots kept, undo restores", () => {
  const lot = freshLot();
  assert.equal(lots.getLot(TENANT, lot.id).title, "Lot of 3 muscle cars");
  assert.equal(lots.getLot("someone-else", lot.id), null);
  const edited = lots.updateLot(TENANT, lot.id, { price: 30 });
  assert.equal(edited.ok, true);
  assert.equal(edited.lot.price, 30);
  assert.equal(edited.previous.price, 25);
  const undone = lots.undoLot(TENANT, lot.id);
  assert.equal(undone.ok, true);
  assert.equal(undone.lot.price, 25);
  const shrunk = lots.updateLot(TENANT, lot.id, { memberSkus: ["CAR-1", "CAR-3"] });
  assert.equal(shrunk.ok, true);
  assert.deepEqual(lots.undoLot(TENANT, lot.id).lot.memberSkus, ["CAR-1", "CAR-2", "CAR-3"]);
  // a lot always keeps at least 2 members
  assert.equal(lots.updateLot(TENANT, lot.id, { memberSkus: ["CAR-1"] }).ok, false);
  // undo with no history left is a clean error, not a crash
  const lone = freshLot({ title: "Undo me" });
  assert.equal(lots.undoLot(TENANT, lone.id).ok, false);
});

test("lotPhotoOrder: group photo first, then every member's photos in member order, deduped", () => {
  const lot = { groupPhotoUrl: GROUP_PHOTO, memberSkus: ["CAR-2", "CAR-3"] };
  const order = lots.lotPhotoOrder(lot, INVENTORY);
  assert.equal(order[0].role, "group");
  assert.equal(order[0].url, GROUP_PHOTO);
  assert.deepEqual(order.slice(1).map((p) => p.from), ["CAR-2", "CAR-3", "CAR-3", "CAR-3"]);
  assert.deepEqual(order.slice(1).map((p) => p.url), ["https://cdn.example/car2.jpg", "https://cdn.example/car3.jpg", "https://cdn.example/car3-back.jpg", "https://cdn.example/car3-box.jpg"]);
});

// ---------- lot_create tool ----------

test("lot_create: Confirm card shows title, price, members, stock, photo counts and photo order; nothing saved before confirm", async () => {
  const before = lots.listLots(TENANT).length;
  const r = await tools.runTool("lot_create", { title: "Lot of 3 muscle cars", price: 25, memberSkus: ["CAR-1", "CAR-2", "CAR-3"], groupPhotoUrl: GROUP_PHOTO }, depsBase);
  assert.equal(r.action.type, "lot_create");
  assert.match(r.action.summary, /\$25\.00/);
  assert.match(r.action.summary, /CAR-1/);
  assert.match(r.action.summary, /CAR-3/);
  assert.match(r.action.summary, /group photo first/i);
  assert.match(r.action.summary, /quantity 1 complete lot/); // scarcest member is CAR-3 (1 unit)
  assert.match(r.result.note, /only after he confirms/i);
  assert.equal(lots.listLots(TENANT).length, before); // nothing written from the tool
});

test("lot_create: refuses guessing, single-member, out-of-stock, blocked, missing group photo", async () => {
  assert.match((await tools.runTool("lot_create", { title: "x", price: 25, memberSkus: ["CAR-1"], groupPhotoUrl: GROUP_PHOTO }, depsBase)).result.error, /at least 2|two/i);
  assert.match((await tools.runTool("lot_create", { title: "x", price: 25, memberSkus: ["CAR-1", "NOPE-9"], groupPhotoUrl: GROUP_PHOTO }, depsBase)).result.error, /NOPE-9/);
  assert.match((await tools.runTool("lot_create", { title: "x", price: 25, memberSkus: ["CAR-1", "EMPTY-1"], groupPhotoUrl: GROUP_PHOTO }, depsBase)).result.error, /0 in stock/);
  assert.match((await tools.runTool("lot_create", { title: "Base Set 2 Charizard 4/130 lot", price: 25, memberSkus: ["CAR-1", "CAR-2"], groupPhotoUrl: GROUP_PHOTO }, depsBase)).result.error, /can't be listed/i);
  assert.match((await tools.runTool("lot_create", { title: "x", price: 25, memberSkus: ["CAR-1", "CAR-2"], groupPhotoUrl: "" }, depsBase)).result.error, /group photo/i);
  assert.match((await tools.runTool("lot_create", { title: "x", price: 25, memberSkus: ["CAR-1", "CAR-2"], groupPhotoUrl: "http://x.example/g.jpg" }, depsBase)).result.error, /group photo/i);
});

// ---------- lot_edit tool ----------

test("lot_edit: unknown lot -> plain error; add_member validates stock and blocks dupes; remove keeps 2 minimum", async () => {
  assert.match((await tools.runTool("lot_edit", { lotId: "lot-nope", operation: "set_price", price: 1 }, { ...depsBase, getLot: async () => null })).result.error, /can't find that lot/i);
  const lot = freshLot({ title: "Edit me" });
  const deps = { ...depsBase, getLot: async () => lots.getLot(TENANT, lot.id) };
  assert.match((await tools.runTool("lot_edit", { lotId: lot.id, operation: "add_member", memberSku: "CAR-1" }, deps)).result.error, /already in this lot/);
  assert.match((await tools.runTool("lot_edit", { lotId: lot.id, operation: "add_member", memberSku: "NOPE-9" }, deps)).result.error, /NOPE-9/);
  const added = await tools.runTool("lot_edit", { lotId: lot.id, operation: "add_member", memberSku: "EMPTY-1" }, deps);
  assert.match(added.result.error, /0 in stock/);
  const edited = await lots.updateLot(TENANT, lot.id, { memberSkus: ["CAR-1", "CAR-2"] });
  assert.equal(edited.ok, true);
  assert.match((await tools.runTool("lot_edit", { lotId: lot.id, operation: "remove_member", memberSku: "CAR-1" }, { ...depsBase, getLot: async () => lots.getLot(TENANT, lot.id) })).result.error, /at least 2 members/);
});

test("lot_edit: set_price/set_group_photo/set_title validate; undo proposes restore; every op is a Confirm card", async () => {
  const lot = freshLot({ title: "Price me" });
  const deps = { ...depsBase, getLot: async () => lots.getLot(TENANT, lot.id) };
  assert.match((await tools.runTool("lot_edit", { lotId: lot.id, operation: "set_price", price: 0 }, deps)).result.error, /price/i);
  const priced = await tools.runTool("lot_edit", { lotId: lot.id, operation: "set_price", price: 33.3 }, deps);
  assert.equal(priced.action.type, "lot_edit");
  assert.equal(priced.action.price, 33.3);
  assert.match(priced.action.summary, /\$25\.00.*\$33\.30/);
  assert.match((await tools.runTool("lot_edit", { lotId: lot.id, operation: "set_group_photo", groupPhotoUrl: "javascript:alert(1)" }, deps)).result.error, /https/i);
  const photo = await tools.runTool("lot_edit", { lotId: lot.id, operation: "set_group_photo", groupPhotoUrl: "https://cdn.example/new-group.jpg" }, deps);
  assert.equal(photo.action.operation, "set_group_photo");
  assert.match(photo.action.summary, /group photo first/i);
  assert.match((await tools.runTool("lot_edit", { lotId: lot.id, operation: "set_title", title: "x".repeat(81) }, deps)).result.error, /80/);
  assert.match((await tools.runTool("lot_edit", { lotId: lot.id, operation: "set_title", title: "Base Set 2 Charizard 4/130" }, deps)).result.error, /can't be listed/i);
  const undo = await tools.runTool("lot_edit", { lotId: lot.id, operation: "undo" }, deps);
  assert.equal(undo.action.operation, "undo");
  assert.match(undo.action.summary, /[Uu]ndo/);
});

// ---------- confirm.ts handlers ----------

test("confirm.ts: lot handlers re-check real inventory, snapshot for undo, and never list/post", () => {
  const src = fs.readFileSync(path.join(process.cwd(), "pages/api/buddy/confirm.ts"), "utf8");
  const createStart = src.indexOf('action?.type === "lot_create"');
  const editStart = src.indexOf('action?.type === "lot_edit"');
  const unknownStart = src.indexOf("I don't know that action");
  assert.ok(createStart > 0 && editStart > 0 && unknownStart > editStart);
  const createBlock = src.slice(createStart, editStart);
  const editBlock = src.slice(editStart, unknownStart);
  assert.match(createBlock, /getStockItem\(session\.tenantId, sku\)/);
  assert.match(createBlock, /assertListable/);
  assert.match(createBlock, /findBlockedListing\(row\)/);
  assert.match(createBlock, /lotsLib\.createLot/);
  assert.doesNotMatch(createBlock, /PUBLISH_LIVE|AddFixedPriceItem|tradingRequest|createGroupListing/);
  assert.match(editBlock, /lotsLib\.undoLot/);
  assert.match(editBlock, /lotsLib\.updateLot/);
  assert.match(editBlock, /getStockItem\(session\.tenantId, sku\)/); // add_member re-verified
  assert.doesNotMatch(editBlock, /PUBLISH_LIVE|AddFixedPriceItem|tradingRequest|createGroupListing/);
});

"use strict";
// scripts/test-buddy-listings.js
// Buddy round-2 Step 2, group 5 (last Step 2 route): /api/listings —
//   listings_list         (read-only saved generated listings)
//   propose_listing_save  (Confirm card; create or overwrite; previous version kept)
//   propose_listing_delete(Confirm card; full contents kept)
// Deletes and overwrites never happen outside an approved Confirm card.
// The Base Set 2 Charizard 4/130 is refused on save. All stores stubbed/mocked.

process.env.DATA_DIR = require("node:fs").mkdtempSync(require("node:path").join(require("node:os").tmpdir(), "bl-buddy-listings-"));

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { loadTsModule } = require("./helpers/load-ts");
const tools = loadTsModule("lib/buddy/tools.ts");

const depsBase = { listProducts: async () => [], listOrders: async () => [] };
const CHARIZARD = { title: "Pokemon Base Set 2 Charizard 4/130" };

// ---------- listings_list ----------

test("listings_list: id charset validated; read-only note; dep optional-friendly", async () => {
  const bad = await tools.runTool("listings_list", { id: "bad id!" }, depsBase);
  assert.match(bad.result.error, /id/i);
  const deps = { ...depsBase, listingsList: async () => ({ ok: true, items: [{ id: "abc", title: "Nike Hoodie", outputs: 3 }] }) };
  const r = await tools.runTool("listings_list", {}, deps);
  assert.equal(r.result.ok, true);
  assert.equal(r.result.items.length, 1);
  assert.equal(r.action, undefined, "listing list never creates a Confirm card");
  assert.match(r.result.note, /read-only/i);
});

// ---------- propose_listing_save ----------

test("propose_listing_save: requires input; outputs bounded; id charset checked", async () => {
  const noInput = await tools.runTool("propose_listing_save", {}, depsBase);
  assert.match(noInput.result.error, /input/i);
  const big = { input: { title: "Hoodie" }, outputs: new Array(51).fill({}) };
  assert.match((await tools.runTool("propose_listing_save", big, depsBase)).result.error, /50/);
  const badId = await tools.runTool("propose_listing_save", { id: "x y z", input: { title: "Hoodie" } }, depsBase);
  assert.match(badId.result.error, /id/i);
});

test("propose_listing_save: Base Set 2 Charizard 4/130 refused", async () => {
  const r = await tools.runTool("propose_listing_save", { input: CHARIZARD }, depsBase);
  assert.match(r.result.error, /can't be listed/i);
  assert.equal(r.action, undefined);
});

test("propose_listing_save: create and overwrite both carry the Confirm card and undo expectations", async () => {
  const create = await tools.runTool("propose_listing_save", { input: { title: "Nike Hoodie", price: "32" } }, depsBase);
  assert.equal(create.action.type, "listing_save");
  assert.equal(create.action.item.id, null);
  assert.match(create.action.summary, /Save a new/);
  const overwrite = await tools.runTool("propose_listing_save", { id: "listing-1", input: { title: "Nike Hoodie" } }, depsBase);
  assert.equal(overwrite.action.item.id, "listing-1");
  assert.match(overwrite.action.summary, /Overwrite/);
  assert.match(overwrite.result.note, /Nothing is saved until he confirms/);
});

// ---------- propose_listing_delete ----------

test("propose_listing_delete: id required and validated; Confirm card keeps contents", async () => {
  assert.match((await tools.runTool("propose_listing_delete", {}, depsBase)).result.error, /id/i);
  assert.match((await tools.runTool("propose_listing_delete", { id: "bad id" }, depsBase)).result.error, /id/i);
  const r = await tools.runTool("propose_listing_delete", { id: "listing-9" }, depsBase);
  assert.equal(r.action.type, "listing_delete");
  assert.match(r.action.summary, /contents is kept/i);
  assert.equal(r.result.action, undefined, "delete never runs in chat — Confirm card only");
});

// ---------- static contracts (confirm door, not chat) ----------

test("confirm.ts: listing_save/listing_delete re-read the prior listing and refuse without it", () => {
  const src = fs.readFileSync(path.join(process.cwd(), "pages/api/buddy/confirm.ts"), "utf8");
  assert.ok(src.includes('action?.type === "listing_save"'), "listing_save handler missing");
  assert.ok(src.includes('action?.type === "listing_delete"'), "listing_delete handler missing");
  assert.ok(src.includes("previous = await getListing(id, session.tenantId)"), "prior listing must be re-read before save/delete");
  assert.ok(src.includes("assertListable(input)"), "listing save runs the blocked-item guard");
  assert.ok(src.includes("outputs.length > 50"), "outputs are bounded on the confirm path too");
});

test("listings store stays tenant-scoped: Buddy never passes a client-supplied tenant", () => {
  const confirm = fs.readFileSync(path.join(process.cwd(), "pages/api/buddy/confirm.ts"), "utf8");
  const saveBlock = confirm.slice(confirm.indexOf('action?.type === "listing_save"'), confirm.indexOf('action?.type === "listing_delete"'));
  assert.ok(saveBlock.includes("session.tenantId"), "tenant comes from the session");
  assert.ok(!saveBlock.includes("action.tenantId"), "tenant never comes from the action payload");
});

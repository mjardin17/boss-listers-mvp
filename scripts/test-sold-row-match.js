"use strict";
// Matching sold inventory rows (no order ID) to eBay orders: confident only when clearly one order.
const test = require("node:test");
const assert = require("node:assert/strict");
const { matchSoldRows, titleSimilarity } = require("../lib/soldRowMatch");

const row = (over = {}) => ({
  id: "1",
  sku: "CARD-1",
  title: "Charizard Base Set Holo",
  soldAt: "2026-12-10T12:00:00Z",
  quantity: 1,
  askPrice: 40,
  ...over,
});
const order = (over = {}) => ({
  orderId: "O-1",
  soldAt: "2026-12-10T15:00:00Z",
  lines: [{ sku: "CARD-1", title: "Charizard Base Set Holo", quantity: 1, total: 40 }],
  ...over,
});

test("one clear order with the same SKU, date and price is matched automatically", () => {
  const out = matchSoldRows({ soldRows: [row()], orders: [order()] });
  assert.equal(out.confident.length, 1);
  assert.equal(out.confident[0].orderId, "O-1");
  assert.equal(out.unsure.length, 0);
});

test("two orders that fit about equally are not guessed: the row waits for Josh", () => {
  const out = matchSoldRows({
    soldRows: [row()],
    orders: [order(), order({ orderId: "O-2", soldAt: "2026-12-10T16:00:00Z" })],
  });
  assert.equal(out.confident.length, 0);
  assert.equal(out.unsure.length, 1);
  assert.ok(out.unsure[0].reasons.some((r) => /about as well/.test(r)));
});

test("a price that disagrees with the listed price is unsure, not confident", () => {
  const out = matchSoldRows({
    soldRows: [row({ askPrice: 40 })],
    orders: [order({ lines: [{ sku: "CARD-1", title: "Charizard Base Set Holo", quantity: 1, total: 10 }] })],
  });
  assert.equal(out.confident.length, 0);
  assert.equal(out.unsure.length, 1);
  assert.ok(out.unsure[0].reasons.some((r) => /listed/.test(r)));
});

test("a title-only match with a different SKU is never confident", () => {
  const out = matchSoldRows({
    soldRows: [row({ sku: "OTHER-9" })],
    orders: [order()],
  });
  assert.equal(out.confident.length, 0);
  assert.equal(out.unsure.length, 1);
});

test("a row that fits no order at all is left alone", () => {
  const out = matchSoldRows({
    soldRows: [row({ sku: "ZZZ", title: "Garden hose" })],
    orders: [order()],
  });
  assert.deepEqual(out, { confident: [], unsure: [], none: ["1"] });
});

test("one order cannot be claimed by two sold rows: both go to Josh", () => {
  const out = matchSoldRows({
    soldRows: [row({ id: "1" }), row({ id: "2" })],
    orders: [order()],
  });
  assert.equal(out.confident.length, 0);
  assert.equal(out.unsure.length, 2);
});

test("title similarity is a share of shared words and null for empty titles", () => {
  assert.equal(titleSimilarity("", "x"), null);
  assert.equal(titleSimilarity("red mug", "red mug"), 1);
  assert.ok(titleSimilarity("red mug", "blue mug") > 0 && titleSimilarity("red mug", "blue mug") < 1);
});

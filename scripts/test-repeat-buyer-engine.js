"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  buyerKeyHash, orderHasOptOut, messageHasOptOut, buildRepeatBuyerProfiles, isListedRecently,
  findMatchingStock, draftRepeatBuyerMessage, mondayWeekStart,
} = require("../lib/repeatBuyerEngine");

const secret = "inline-fixture-secret";
const now = Date.parse("2026-12-12T12:00:00.000Z");
const products = [
  { sku: "old-1", category: "Collectibles", brand: "Acme", size: "Large", title: "Acme vintage jacket Large", price: 42, status: "active", quantity: 1, published: true, listed_at: "2026-12-11T10:00:00.000Z" },
  { sku: "new-1", category: "Collectibles", brand: "Acme", size: "Large", title: "Acme new jacket Large", price: 45, status: "active", quantity: 1, published: true, listed_at: "2026-12-12T08:00:00.000Z" },
  { sku: "wrong-size", category: "Collectibles", brand: "Acme", size: "Small", title: "Acme jacket Small", price: 44, status: "active", quantity: 1, published: true, listed_at: "2026-12-12T08:00:00.000Z" },
  { sku: "stale", category: "Collectibles", brand: "Acme", size: "Large", title: "Acme old jacket", price: 42, status: "active", quantity: 1, published: true, listed_at: "2026-11-01T10:00:00.000Z" },
  { sku: "draft", category: "Collectibles", brand: "Acme", size: "Large", title: "Acme unlisted jacket", price: 42, status: "active", quantity: 1, published: false, listed_at: "2026-12-12T08:00:00.000Z" },
];
const order = (id, extra = {}) => ({ id, marketplace_order_id: id, marketplace: "ebay", buyer_id: "fixture-buyer-42", buyer_name: "Sam", order_status: "shipped", order_items: [{ sku: "old-1", title: "Acme vintage jacket Large", unit_price: 42 }], ...extra });

test("requires stable marketplace buyer identity and two distinct completed orders", () => {
  const profiles = buildRepeatBuyerProfiles({ orders: [order("one"), order("two"), order("two"), order("cancelled", { order_status: "cancelled" }), order("pending", { order_status: "pending" }), { ...order("nameless-id"), buyer_id: null, buyer_email: null }], products, secret });
  assert.equal(profiles.length, 1);
  assert.equal(profiles[0].orderCount, 2);
  assert.deepEqual(profiles[0].categories, ["Collectibles"]);
  assert.deepEqual(profiles[0].brands, ["Acme"]);
  assert.deepEqual(profiles[0].sizes, ["Large"]);
  assert.deepEqual(profiles[0].priceRange, { min: 42, max: 42 });
  assert.match(profiles[0].keyHash, /^[a-f0-9]{64}$/);
  assert.equal(JSON.stringify(profiles).includes("fixture-buyer-42"), false);
});

test("hashes are marketplace-scoped and never falls back to a buyer name", () => {
  assert.notEqual(buyerKeyHash(order("1"), secret), buyerKeyHash({ ...order("2"), marketplace: "etsy" }, secret));
  assert.equal(buyerKeyHash({ marketplace: "ebay", buyer_name: "Sam" }, secret), null);
});

test("a shared verified email yields one cross-marketplace weekly identity and combines orders", () => {
  const ebay = buyerKeyHash({ marketplace: "ebay", buyer_email: "Same.Buyer@example.test" }, secret);
  const etsy = buyerKeyHash({ marketplace: "etsy", buyer_email: "same.buyer@example.test" }, secret);
  assert.equal(ebay, etsy);
  const profiles = buildRepeatBuyerProfiles({ orders: [order("one", { buyer_email: "Same.Buyer@example.test" }), order("two", { marketplace: "etsy", buyer_email: "same.buyer@example.test" })], products, secret });
  assert.equal(profiles.length, 1);
  assert.equal(profiles[0].orderCount, 2);
  assert.deepEqual(profiles[0].marketplaces.sort(), ["ebay", "etsy"]);
});

test("detects explicit consent withdrawal and opt-out flags from raw order payloads", () => {
  assert.equal(orderHasOptOut({ raw_data: { marketingConsent: false } }), true);
  assert.equal(orderHasOptOut({ raw_data: { buyer: { opted_out: true } } }), true);
  assert.equal(orderHasOptOut({ raw_data: { marketingConsent: true, opted_out: false } }), false);
  assert.equal(messageHasOptOut("STOP"), true);
  assert.equal(messageHasOptOut("Please unsubscribe me"), true);
  assert.equal(messageHasOptOut("Thanks, please stop by next week"), false);
});

test("matches only recently listed, published stock against learned tastes and price range", () => {
  const profile = buildRepeatBuyerProfiles({ orders: [order("a"), order("b")], products, secret })[0];
  const hits = findMatchingStock([profile], products, { now, lookbackDays: 7 });
  assert.equal(hits.length, 1);
  assert.equal(hits[0].product.sku, "new-1");
  assert.deepEqual(hits[0].matchedOn.sort(), ["brand", "category", "size"]);
  assert.equal(isListedRecently(products[3], now), false);
  assert.equal(isListedRecently(products[4], now), false);
});

test("enforces opt-out and one-draft-per-buyer-week filters and makes only a copyable draft", () => {
  const profile = buildRepeatBuyerProfiles({ orders: [order("a"), order("b")], products, secret })[0];
  const identity = `${profile.marketplace}:${profile.keyHash}`;
  assert.deepEqual(findMatchingStock([profile], products, { now, weeklyDrafts: new Set([profile.keyHash]) }), []);
  assert.deepEqual(findMatchingStock([profile], products, { now, weeklyDrafts: new Set([identity]) }), []);
  assert.deepEqual(findMatchingStock([profile], products, { now, optedOutKeys: new Set([identity]) }), []);
  const match = findMatchingStock([profile], products, { now })[0];
  const text = draftRepeatBuyerMessage(match);
  assert.match(text, /^Hi Sam,/);
  assert.match(text, /\$45\.00/);
  assert.match(text, /No pressure/);
});

test("computes a stable Monday UTC rate-limit bucket", () => {
  assert.equal(mondayWeekStart(new Date("2026-12-12T12:00:00Z")), "2026-12-07");
  assert.equal(mondayWeekStart(new Date("2026-12-07T00:01:00Z")), "2026-12-07");
});

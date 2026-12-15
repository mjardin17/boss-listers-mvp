// Recent sales for Empire (lib/empireSales.js). No server, no selling site.
const test = require("node:test");
const assert = require("node:assert");
const { salesReport } = require("../lib/empireSales");
const { readSold } = require("../lib/storefrontsRead");

const raw = (over) => ({
  orderId: "1", creationDate: "2026-12-15T02:18:00.000Z", orderFulfillmentStatus: "NOT_STARTED", orderPaymentStatus: "PAID",
  cancelStatus: { cancelState: "NONE_REQUESTED" }, pricingSummary: { total: { value: "17.98", currency: "USD" } },
  buyer: { username: "SECRETBUYER" }, buyerCheckoutNotes: "SECRETNOTE",
  lineItems: [{ lineItemId: "9", sku: "ebay-1", title: "Blaster", quantity: 1 }], ...over,
});
const sold = (orders) => readSold("https://x", {}, async () => ({ ok: true, status: 200, json: async () => ({ orders }), text: async () => JSON.stringify({ orders }) }));
const one = async (over) => salesReport({ ebaySold: await sold([raw(over)]), events: [] }).sales[0];

test("a paid, unshipped eBay order needs shipping", async () => {
  const s = await one({});
  assert.deepStrictEqual(s, {
    id: "ebay:1", site: "ebay", soldAt: "2026-12-15T02:18:00.000Z", total: 17.98, currency: "USD",
    items: [{ sku: "ebay-1", title: "Blaster", quantity: 1 }], state: "paid", needsShipping: true,
  });
});

test("shipped, cancelled, refunded and unpaid orders never say ship it", async () => {
  assert.strictEqual((await one({ orderFulfillmentStatus: "FULFILLED" })).needsShipping, false);
  for (const [over, state] of [
    [{ cancelStatus: { cancelState: "CANCELED" } }, "canceled"],
    [{ cancelStatus: { cancelState: "IN_PROGRESS" } }, "cancel_requested"],
    [{ orderPaymentStatus: "FULLY_REFUNDED" }, "refunded"],
    [{ orderPaymentStatus: "PENDING" }, "unpaid"],
  ]) {
    const s = await one(over);
    assert.strictEqual(s.state, state);
    assert.strictEqual(s.needsShipping, false);
  }
});

test("a partly shipped order still needs shipping", async () => {
  assert.strictEqual((await one({ orderFulfillmentStatus: "IN_PROGRESS" })).needsShipping, true);
});

test("no buyer details leave BossListers", async () => {
  const text = JSON.stringify(salesReport({ ebaySold: await sold([raw({})]), events: [] }));
  assert.ok(!text.includes("SECRET"));
});

test("a failed read says so instead of looking like no sales", () => {
  const r = salesReport({ ebaySold: { available: false, note: "down", orders: [] }, events: null });
  assert.deepStrictEqual(r.sources.ebay, { ok: false, note: "down" });
  assert.strictEqual(r.sources.otherSites.ok, false);
  assert.deepStrictEqual(r.sales, []);
});

const test = require("node:test");
const assert = require("node:assert/strict");
const { checkReadKey, stockItem, orderRow } = require("../lib/readOnlyFeed");

const KEY = "k".repeat(40);

test("read feed is off without a long key, and refuses missing or wrong keys", () => {
  assert.equal(checkReadKey({ "x-read-key": "x" }, {}).status, 503);
  assert.equal(checkReadKey({ "x-read-key": "x" }, { READ_FEED_KEY: "short" }).status, 503);
  assert.equal(checkReadKey({}, { READ_FEED_KEY: KEY }).status, 401);
  assert.equal(checkReadKey({ "x-read-key": "wrong" }, { READ_FEED_KEY: KEY }).status, 401);
  assert.equal(checkReadKey({ "x-read-key": KEY }, { READ_FEED_KEY: KEY }).ok, true);
});

test("orders in the feed carry no buyer details", () => {
  const row = orderRow({ id: 1, marketplace: "ebay", marketplace_order_id: "A1", order_status: "paid", total_amount: "42.5",
    buyer_name: "Pat", buyer_email: "pat@example.com", shipping_address: "1 Main St", order_items: [{ sku: "S1", title: "Jeans", quantity: 1 }], created_at: "2026-12-10" });
  const text = JSON.stringify(row);
  assert.equal(row.total, 42.5);
  assert.ok(!/Pat|example\.com|Main St/.test(text));
});

test("stock items keep only safe fields and https photos", () => {
  const item = stockItem({ sku: "S1", title: "Jeans", quantity: "3", price: "40", cost: "10", image_url: "http://x/y.jpg", tenant_id: "t" }, "listed");
  assert.equal(item.quantity, 3);
  assert.equal(item.image, null);
  assert.ok(!("cost" in item) && !("tenant_id" in item));
});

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
    buyer_name: "Pat", buyer_email: "pat@example.com", shipping_address: "1 Main St", order_items: [{ sku: "S1", title: "Jeans", quantity: 1 }], sold_at: "2026-12-09T14:00:00Z", created_at: "2026-12-10" });
  const text = JSON.stringify(row);
  assert.equal(row.total, 42.5);
  assert.equal(row.soldAt, "2026-12-09T14:00:00Z");
  assert.equal(row.createdAt, "2026-12-09T14:00:00Z");
  assert.ok(!/Pat|example\.com|Main St/.test(text));
});

test("stock items keep only safe fields and https photos", () => {
  const item = stockItem({ sku: "S1", title: "Jeans", quantity: "3", price: "40", cost: "10", image_url: "http://x/y.jpg", tenant_id: "t" }, "listed");
  assert.equal(item.quantity, 3);
  assert.equal(item.image, null);
  assert.ok(!("cost" in item) && !("tenant_id" in item));
});

const { checkEditKey, editRequest } = require("../lib/readOnlyFeed");

test("edit key is separate from the read key", () => {
  const env = { READ_FEED_KEY: "r".repeat(40), EDIT_FEED_KEY: "e".repeat(40) };
  assert.equal(checkEditKey({ "x-edit-key": env.READ_FEED_KEY }, env).status, 401);
  assert.equal(checkEditKey({ "x-edit-key": env.EDIT_FEED_KEY }, env).ok, true);
});

test("edit requests allow only a title or a photo", () => {
  assert.deepEqual(editRequest({ action: "title", sku: "S1", title: "Jeans" }).request, { action: "update", sku: "S1", fields: { title: "Jeans" } });
  assert.equal(editRequest({ action: "photo", sku: "S1", photo: "data:x" }).request.action, "photo");
  assert.equal(editRequest({ action: "update", sku: "S1", fields: { price: 1, quantity: 9 } }).ok, false);
  assert.equal(editRequest({ action: "archive", sku: "S1" }).ok, false);
  assert.equal(editRequest({ action: "title", sku: "S1" }).ok, false);
});

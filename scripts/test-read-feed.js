const test = require("node:test");
const assert = require("node:assert/strict");
const { checkReadKey, stockItem, orderRow, mergeFeedOrders, morningRunSummary, localDateKey, buddyLiveHref } = require("../lib/readOnlyFeed");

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

test("Shelfline sales merge live eBay orders with stored orders and expose platform date as createdAt", () => {
  const rows = mergeFeedOrders([
    { id: "db1", marketplace: "payhip", marketplace_order_id: "P1", total_price: "4.50", created_at: "2026-12-12T10:00:00Z", sold_at: null },
    { id: "db2", marketplace: "ebay", marketplace_order_id: "E1", total_price: "10.00", sold_at: "2026-12-01T15:30:00Z" },
  ], { ebay: { sold: { orders: [
    { orderId: "E1", createdAt: "2026-12-01T15:30:00Z", total: "10.00", items: ["Already imported"] },
    { orderId: "E2", createdAt: "2026-12-02T16:00:00Z", total: "12.25", lineItems: [{ sku: "S2", title: "Real book", quantity: 1 }] },
    { orderId: "E3", createdAt: null, total: "99.00", items: ["No verified date"] },
  ] } } }, [
    { event_key: "shopify:order:SH-1", marketplace: "shopify", event_type: "sale", sku: "S3", quantity: 1, created_at: "2026-12-12T18:00:00Z", payload: { id: "SH-1", processed_at: "2026-12-04T12:00:00Z", total_price: "8.50" } },
    { event_key: "shopify:order:SH-2", marketplace: "shopify", event_type: "sale", sku: "S4", quantity: 1, created_at: "2026-12-12T18:00:00Z", payload: { id: "SH-2" } },
  ]);
  assert.equal(rows.length, 5);
  const live = rows.find((row) => row.siteOrderId === "E2");
  assert.equal(live.createdAt, "2026-12-02T16:00:00.000Z");
  assert.equal(live.soldAt, live.createdAt);
  assert.equal(live.items[0].sku, "S2");
  assert.equal(rows.find((row) => row.siteOrderId === "P1").createdAt, null);
  assert.equal(rows.find((row) => row.siteOrderId === "E3").createdAt, null);
  assert.equal(rows.find((row) => row.siteOrderId === "SH-1").createdAt, "2026-12-04T12:00:00.000Z");
  assert.equal(rows.some((row) => row.siteOrderId === "SH-2"), false);
});

test("Morning Run feed contains status-only sections with generic Buddy Live links", () => {
  const summary = morningRunSummary({
    run_date: "2026-12-12",
    status: "completed_with_failures",
    report: {
      steps: [
        { id: "inventory_sync", status: "done", detail: "safe? no, private connector result" },
        { id: "repeat_buyers", status: "failed", detail: "buyer email should never pass through" },
        { id: "morning_message", status: "skipped" },
        { id: "unknown_step", status: "done", detail: "secret" },
      ],
      approvals: [
        { type: "repeat_buyer_draft", buyerLabel: "Private Customer", message: "private message body", productTitle: "private product" },
        { type: "repeat_buyer_draft", buyerLabel: "Another Customer", message: "private message body" },
        { type: "post_listing", sku: "private-sku", summary: "private approval content" },
      ],
      morningMessage: { revenue: 987, customer: "private" },
    },
  }, { APP_URL: "https://bosslisters.example.test" });
  assert.deepEqual(summary, {
    date: "2026-12-12",
    status: "completed_with_failures",
    done: [{ title: "Inventory sync", href: "https://bosslisters.example.test/buddy-live" }],
    failed: [{ title: "Repeat-buyer drafts", href: "https://bosslisters.example.test/buddy-live" }],
    needsMe: [
      { title: "Review a repeat-buyer draft", href: "https://bosslisters.example.test/buddy-live" },
      { title: "Review a cross-post", href: "https://bosslisters.example.test/buddy-live" },
    ],
  });
  const json = JSON.stringify(summary);
  for (const privateValue of ["Private Customer", "buyer email", "private message", "private-sku", "987", "private product", "connector result"]) assert.equal(json.includes(privateValue), false);
  assert.equal(morningRunSummary(null), null);
});

test("Buddy Live link construction drops credentials from configured app URLs", () => {
  assert.equal(buddyLiveHref({ APP_URL: "https://feed-user:feed-secret@bosslisters.example.test/app" }), "https://bosslisters.example.test/buddy-live");
});

test("Morning Run date follows the configured local timezone", () => {
  assert.equal(localDateKey(new Date("2026-12-12T04:30:00.000Z"), "America/New_York"), "2026-12-11");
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

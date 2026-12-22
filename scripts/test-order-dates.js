const test = require("node:test");
const assert = require("node:assert/strict");
const { platformSoldAt } = require("../lib/orderDates");
const { parseArgs, normalizeMarketplaceEvent, normalizePlatformOrder, fetchRecentEbayOrders } = require("./backfill-order-sold-dates");

test("normalizes real platform order dates from inline eBay, Shopify, Payhip and Whatnot payloads", () => {
  assert.equal(platformSoldAt("ebay", { creationDate: "2026-11-14T16:05:00.000Z" }), "2026-11-14T16:05:00.000Z");
  assert.equal(platformSoldAt("shopify", { processed_at: "2026-11-12T09:30:00Z", created_at: "2026-11-12T09:00:00Z" }), "2026-11-12T09:30:00.000Z");
  assert.equal(platformSoldAt("payhip", { order: { date: "2026-11-10" } }), "2026-11-10T00:00:00.000Z");
  assert.equal(platformSoldAt("whatnot", { created_at: "2026-11-09T12:00:00Z" }), "2026-11-09T12:00:00.000Z");
});

test("does not turn missing or malformed platform dates into a current sale date", () => {
  assert.equal(platformSoldAt("ebay", { orderId: "ebay-1" }), null);
  assert.equal(platformSoldAt("shopify", { created_at: "not a date" }), null);
  assert.equal(platformSoldAt("payhip", { date: "yesterday" }), null);
});

test("backfill normalizes eBay and Shopify order payloads into dated sale rows", () => {
  const ebay = normalizePlatformOrder("ebay", { orderId: "E-24", creationDate: "2026-12-01T15:30:00Z", pricingSummary: { total: { value: "12.50", currency: "USD" } }, lineItems: [{ sku: "S-1", title: "Figure", quantity: 2, lineItemCost: { value: "12.50" } }] });
  assert.equal(ebay.marketplace_order_id, "E-24");
  assert.equal(ebay.sold_at, "2026-12-01T15:30:00.000Z");
  assert.equal(ebay.items[0].sku, "S-1");
  assert.equal(ebay.total_price, 12.5);
  const shopify = normalizePlatformOrder("shopify", { order: { id: 42, processed_at: "2026-12-02T10:00:00Z", total_price: "9.99", currency: "USD", line_items: [{ sku: "S-2", title: "Book", quantity: 1, price: "9.99" }] } });
  assert.equal(shopify.marketplace_order_id, "42");
  assert.equal(shopify.sold_at, "2026-12-02T10:00:00.000Z");
  assert.equal(shopify.items[0].subtotal, 9.99);
  assert.equal(normalizePlatformOrder("ebay", { orderId: "E-no-date" }), null);
});

test("stored marketplace event payloads preserve platform time but never use event receipt time", () => {
  const saved = normalizeMarketplaceEvent({ event_key: "shopify:order:77", marketplace: "shopify", sku: "SKU-77", quantity: 2, created_at: "2026-12-12T20:00:00Z", payload: { id: 77, processed_at: "2026-12-06T10:00:00Z", total_price: "15.00" } });
  assert.equal(saved.marketplace_order_id, "77");
  assert.equal(saved.sold_at, "2026-12-06T10:00:00.000Z");
  assert.equal(normalizeMarketplaceEvent({ event_key: "shopify:order:78", marketplace: "shopify", created_at: "2026-12-12T20:00:00Z", payload: { id: 78 } }), null);
});

test("eBay backfill reads recent fulfillment orders from an inline API fixture", async () => {
  const clients = { ebay: { _getAccessToken: async () => "fixture-token" } };
  let called = false;
  const rows = await fetchRecentEbayOrders({ tenantId: "tenant-fixture", clients, days: 30, limit: 500, fetchImpl: async (url, init) => {
    called = true;
    assert.match(url, /sell\/fulfillment\/v1\/order\?/);
    assert.match(decodeURIComponent(url), /creationdate:\[/);
    assert.equal(init.headers.Authorization, "Bearer fixture-token");
    return { ok: true, json: async () => ({ total: 1, orders: [{ orderId: "E-fixture", creationDate: "2026-12-03T10:00:00Z" }] }) };
  } });
  assert.equal(called, true);
  assert.equal(rows[0].orderId, "E-fixture");
});

test("order-date backfill is dry-run unless --apply is explicitly passed", () => {
  assert.deepEqual(parseArgs([]), { apply: false, limit: 500, days: 90 });
  assert.deepEqual(parseArgs(["--apply", "--limit", "24", "--days", "30"]), { apply: true, limit: 24, days: 30 });
  assert.throws(() => parseArgs(["--limit", "0"]), /1 to 5000/);
  assert.throws(() => parseArgs(["--days", "366"]), /1 to 365/);
  assert.throws(() => parseArgs(["--write"]), /Unknown argument/);
});

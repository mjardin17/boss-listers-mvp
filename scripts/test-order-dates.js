const test = require("node:test");
const assert = require("node:assert/strict");
const { platformSoldAt } = require("../lib/orderDates");
const { parseArgs } = require("./backfill-order-sold-dates");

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

test("order-date backfill is dry-run unless --apply is explicitly passed", () => {
  assert.deepEqual(parseArgs([]), { apply: false, limit: 500 });
  assert.deepEqual(parseArgs(["--apply", "--limit", "24"]), { apply: true, limit: 24 });
  assert.throws(() => parseArgs(["--limit", "0"]), /1 to 5000/);
  assert.throws(() => parseArgs(["--write"]), /Unknown argument/);
});

// node --test scripts/test-dropship.js
// Scoring, draft-only import, monitor flags, and supplier-order gating.
// No network. Finder fixtures are shaped like real API replies, not shown in the UI.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { scoreFind } = require("../lib/dropship/score");
const { buildDropshipDraft } = require("../lib/dropship/draft");
const { saveDropshipDraft } = require("../lib/dropship/save");
const { detectChange, gateApply, runMonitor, observationPatch } = require("../lib/dropship/monitor");
const { buildSupplierOrderDraft, placeSupplierOrder, trackingChanges } = require("../lib/dropship/orders");
const { dashboardRows } = require("../lib/dropship/dashboard");
const { createPoliteMonitor, robotsAllows, parseRobots } = require("../lib/dropship/polite");
const { parseSupplierRef } = require("../lib/dropship/refs");
const { productFromHtml } = require("../lib/dropship/htmlProduct");
const { findDropshipProducts } = require("../lib/dropship/finder");
const { rememberFinds, recallFind } = require("../lib/dropship/recent");

test("score uses only supplied numbers and sums to the total", () => {
  const scored = scoreFind({
    buyPrice: 10,
    sellPrices: [20],
    soldCount: 500,
    singleUnit: true,
    sourceCount: 3,
    freeShipping: true,
  });
  assert.equal(scored.breakdown.reduce((sum, part) => sum + part.points, 0), scored.total);
  assert.equal(scored.breakdown.find((part) => part.key === "priceSpread").points, 40);
  assert.equal(scored.breakdown.find((part) => part.key === "singleUnit").points, 15);
  assert.equal(scored.breakdown.find((part) => part.key === "multiSource").points, 15);
  assert.equal(scored.breakdown.find((part) => part.key === "shipping").points, 10);
  assert.ok(scored.total >= 70);
  assert.equal(scored.suggested, true);
  assert.ok(scored.total <= 100);
});

test("missing score inputs stay at zero instead of a guessed number", () => {
  const scored = scoreFind({});
  assert.equal(scored.total, 0);
  assert.equal(scored.suggested, false);
  for (const part of scored.breakdown) {
    assert.equal(part.points, 0);
    assert.ok(part.note);
  }
  const partial = scoreFind({ buyPrice: 15, sellPrices: [20], soldCompCount: 1, singleUnit: false, sourceCount: 2, shippingCost: 5 });
  assert.equal(partial.breakdown.find((part) => part.key === "priceSpread").points, 20);
  assert.equal(partial.breakdown.find((part) => part.key === "soldComps").points, 4);
  assert.equal(partial.breakdown.find((part) => part.key === "multiSource").points, 0);
  assert.equal(partial.suggested, false);
});

test("a dropship import is a draft with no sell price", () => {
  const made = buildDropshipDraft({
    title: "Canvas tote",
    price: 4.5,
    sellPrice: 22,
    supplier: "AliExpress",
    url: "https://www.aliexpress.com/item/1.html",
    id: "1",
    images: ["https://example.com/tote.jpg", "http://example.com/nope.jpg"],
  }, { tenantId: "tenant-1", now: 1000, sku: "OD-TEST" });
  assert.equal(made.ok, true);
  assert.equal(made.row.status, "draft");
  assert.equal(made.row.quantity, 0);
  assert.equal(made.row.price, 0);
  assert.equal(made.row.published, false);
  assert.equal(made.row.approved_at, null);
  assert.equal(made.row.cost, 4.5);
  assert.equal(made.row.supplier_price, 4.5);
  assert.equal(made.setsSellPrice, false);
  assert.equal(made.lists, false);
  assert.equal(made.placesOrder, false);
  assert.equal(made.row.description.includes("22"), false);
  assert.equal(made.row.image_url, "https://example.com/tote.jpg");
  assert.equal(buildDropshipDraft({ price: 5, sellPrice: 22 }, { tenantId: "tenant-1" }).ok, false);
});

test("a missing supplier column still saves a draft and does not set a sell price", async () => {
  const made = buildDropshipDraft({
    title: "Canvas tote",
    price: 4.5,
    supplier: "AliExpress",
    url: "https://www.aliexpress.com/item/9.html",
    id: "9",
  }, { tenantId: "tenant-1", sku: "OD-LEGACY" });
  const err = new Error("Database request failed");
  err.pgCode = "42703";
  const calls = [];
  let n = 0;
  const saved = await saveDropshipDraft(made.row, async (row) => {
    calls.push(row);
    n += 1;
    if (n === 1) throw err;
    return row;
  });
  assert.equal(saved.migrationRequired, true);
  assert.equal(calls[1].status, "draft");
  assert.equal(calls[1].price, 0);
  assert.equal(calls[1].quantity, 0);
  assert.equal(calls[1].published, false);
  assert.equal(calls[1].supplier_url, undefined);
  assert.match(calls[1].description, /aliexpress\.com\/item\/9\.html/);
  assert.match(calls[1].description, /\$4\.50/);
});

test("monitor flags a real change and does not write the sell price", async () => {
  const changed = detectChange(
    { price: 10, stockState: "in_stock", sellPrice: 25 },
    { price: 12, stockState: "out_of_stock" },
  );
  assert.equal(changed.priceChanged, true);
  assert.equal(changed.stockChanged, true);
  assert.equal(changed.suggestedPrice, 27);
  assert.equal(changed.writesPrice, false);
  const noSell = detectChange({ price: 10, stockState: "in_stock", sellPrice: 0 }, { price: 12, stockState: "in_stock" });
  assert.equal(noSell.flagged, true);
  assert.equal(noSell.suggestedPrice, null);
  const firstReading = detectChange({ price: null, stockState: null }, { price: 12, stockState: "in_stock" });
  assert.equal(firstReading.flagged, false);
  const patch = observationPatch(changed, "2026-12-08T00:00:00.000Z");
  assert.equal("price" in patch, false);
  assert.equal(patch.supplier_price, 12);
  assert.equal(patch.suggested_price, 27);

  const report = await runMonitor({
    products: [
      { sku: "OD-1", title: "Tote", dropship: true, price: 0, supplier_price: 10, supplier_stock_state: "in_stock" },
      { sku: "KEEP", dropship: false, price: 20, supplier_price: 5 },
    ],
    loadOffer: async () => ({ ok: true, price: 14, stockState: "out_of_stock" }),
  });
  assert.equal(report.writesPrice, false);
  assert.equal(report.flags.length, 1);
  assert.equal(report.flags[0].flagged, true);
  assert.equal(report.flags[0].suggestedPrice, null);
});

test("apply requires an explicit confirm and still does not change a price", () => {
  const missing = gateApply({ confirm: false, targetStatus: "draft" });
  assert.equal(missing.ok, false);
  assert.equal(missing.writesPrice, false);
  const live = gateApply({ confirm: true, targetStatus: "active" });
  assert.equal(live.ok, false);
  assert.match(live.reason, /live listing/i);
  const confirmed = gateApply({ confirm: true, targetStatus: "draft" });
  assert.equal(confirmed.applied, false);
  assert.equal(confirmed.writesPrice, false);
});

test("supplier orders stay drafts and are not placed", () => {
  const refused = buildSupplierOrderDraft({
    order: { id: "o1", tenant_id: "t" },
    item: { sku: "IH-1", title: "Lamp", quantity: 1 },
    product: { sku: "IH-1", dropship: false },
  });
  assert.equal(refused.ok, false);
  assert.equal(refused.placed, false);
  const missingQty = buildSupplierOrderDraft({
    order: { id: "o1" },
    item: { sku: "OD-1", title: "Tote" },
    product: { sku: "OD-1", dropship: true, supplier_price: 4 },
  });
  assert.equal(missingQty.ok, false);
  const made = buildSupplierOrderDraft({
    order: { id: "o1", tenant_id: "t", buyer_name: "Ada", ship_address_city: "Austin" },
    item: { sku: "OD-1", title: "Tote", quantity: 2 },
    product: { sku: "OD-1", dropship: true, supplier_name: "AliExpress", supplier_price: 4.5, supplier_url: "https://www.aliexpress.com/item/1.html" },
  });
  assert.equal(made.ok, true);
  assert.equal(made.placed, false);
  assert.equal(made.order.status, "draft");
  assert.equal(made.order.placed_at, null);
  assert.equal(made.order.quantity, 2);
  assert.equal(made.order.cost, 9);
  assert.equal(made.order.ship_to.city, "Austin");
  assert.equal(placeSupplierOrder().placed, false);
  const tracking = trackingChanges({ trackingNumber: "1Z999", carrier: "UPS", now: "2026-12-08T00:00:00.000Z" });
  assert.equal(tracking.ok, true);
  assert.equal(tracking.changes.tracking_number, "1Z999");
  assert.equal(tracking.changes.carrier, "UPS");
  assert.equal(tracking.changes.shipped_at, "2026-12-08T00:00:00.000Z");
  assert.equal(tracking.placesOrder, false);
  assert.equal(tracking.changesPrice, false);
  assert.equal("price" in tracking.changes, false);
  assert.equal(trackingChanges({ trackingNumber: "  " }).ok, false);
});

test("the dashboard leaves unknown cells blank and skips products that are not dropship", () => {
  const rows = dashboardRows({
    products: [
      { sku: "OD-1", title: "Tote", dropship: true, price: 0, supplier_price: null, supplier_name: "AliExpress", status: "draft", published: false },
      { sku: "OD-2", title: "Lamp", dropship: true, price: 20, supplier_price: 8, supplier_stock_state: "in_stock", status: "active", published: true, ebay_listing_id: "123" },
      { sku: "IH-1", title: "Owned", dropship: false, price: 15, cost: 4, status: "active", published: true },
    ],
    listings: [{ sku: "OD-2", marketplace: "facebook", status: "active", listed_price: 22 }],
  });
  const draft = rows.find((row) => row.sku === "OD-1");
  assert.equal(draft.store, "");
  assert.equal(draft.buyPrice, null);
  assert.equal(draft.sellPrice, null);
  assert.equal(draft.margin, null);
  assert.equal(draft.stockState, "");
  assert.equal(rows.some((row) => row.sku === "IH-1"), false);
  const ebay = rows.find((row) => row.sku === "OD-2" && row.storeId === "ebay");
  assert.equal(ebay.buyPrice, 8);
  assert.equal(ebay.sellPrice, 20);
  assert.equal(ebay.margin, 12);
  const shop = rows.find((row) => row.sku === "OD-2" && row.storeId === "cloudflare_shop");
  assert.equal(shop.sellPrice, 20);
  assert.equal(shop.margin, 12);
  const facebook = rows.find((row) => row.sku === "OD-2" && row.storeId === "facebook");
  assert.equal(facebook.sellPrice, 22);
  assert.equal(facebook.store, "Facebook (jardinsoutpost)");
});

test("robots.txt disallows a path and a block backs off", async () => {
  const parsed = parseRobots("User-agent: *\nDisallow: /private\nAllow: /private/ok\nCrawl-delay: 1\n");
  assert.equal(robotsAllows(parsed, "/private/secret"), false);
  assert.equal(robotsAllows(parsed, "/private/ok"), true);
  assert.equal(robotsAllows(parsed, "/catalog"), true);

  const calls = [];
  let now = 1_000;
  const polite = createPoliteMonitor({
    now: () => now,
    sleep: async () => {},
    fetchPage: async (url) => {
      calls.push(url);
      if (url.endsWith("/robots.txt")) return { status: 200, text: "User-agent: *\nDisallow: /private\n" };
      if (url.includes("/blocked")) return { status: 429, text: "" };
      return { status: 200, text: "x".repeat(21000) };
    },
  });
  const denied = await polite.fetch("https://shop.example/private");
  assert.match(denied.reason, /disallows/);
  assert.equal(calls.some((url) => url.includes("/private") && !url.endsWith("/robots.txt")), false);
  const blocked = await polite.fetch("https://shop.example/blocked");
  assert.equal(blocked.ok, false);
  const duringBackoff = await polite.fetch("https://shop.example/catalog");
  assert.match(duringBackoff.reason, /Backing off/);
  assert.equal(calls.filter((url) => url.includes("/catalog")).length, 0);
});

test("a page with no product name is not turned into a product", () => {
  assert.equal(productFromHtml("<html><title></title></html>").ok, false);
  const parsed = productFromHtml(`<html><script type="application/ld+json">{"@type":"Product","name":"Canvas tote","image":"https://cdn.example/a.jpg","offers":{"price":"12.00","priceCurrency":"USD","availability":"https://schema.org/InStock"}}</script></html>`);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.title, "Canvas tote");
  assert.equal(parsed.price, 12);
  assert.equal(parsed.stockState, "in_stock");
  assert.deepEqual(parsed.images, ["https://cdn.example/a.jpg"]);
});

test("a bare id is not assigned to a guessed supplier", () => {
  assert.equal(parseSupplierRef("123456").ok, false);
  const ali = parseSupplierRef("https://www.aliexpress.com/item/100500.html");
  assert.equal(ali.ok, true);
  assert.equal(ali.supplier, "AliExpress");
  assert.equal(ali.id, "100500");
});

test("finder scores source replies and does not pad the top 10", async () => {
  const item = {
    productId: "1001",
    title: { displayTitle: "Silicone Spatula Heat Resistant Kitchen" },
    prices: { salePrice: { minPrice: "8.00" } },
    trade: { tradeDesc: "600 sold" },
    evaluation: { starRating: "4.8" },
    sellingPoints: ["free shipping"],
    image: { imgUrl: "https://cdn.example/spatula.jpg" },
  };
  const html = `<html>${"x".repeat(500)}"itemList":{"content":[${JSON.stringify(item)}]}}</html>`;
  const ebayItems = Array.from({ length: 11 }, (_, i) => ({
    itemId: `v1|${i}|0`,
    title: "Silicone Spatula Heat Resistant Kitchen",
    itemWebUrl: `https://www.ebay.com/itm/${100 + i}`,
    price: { value: "20.00", currency: "USD" },
    shippingOptions: [{ shippingCostType: "FIXED", shippingCost: { value: "5.00", currency: "USD" } }],
  }));
  const report = await findDropshipProducts({
    query: "Silicone Spatula Heat Resistant Kitchen",
    env: { EBAY_APP_TOKEN: "app-token" },
    pauseMs: 0,
    polite: { fetch: async () => ({ ok: true, status: "ok", text: html }) },
    fetchImpl: async (url) => {
      if (String(url).includes("item_summary/search")) return { ok: true, status: 200, json: async () => ({ itemSummaries: ebayItems }) };
      throw new Error(`unexpected fetch ${url}`);
    },
  });
  assert.equal(report.ok, true);
  assert.equal(report.reportOnly, true);
  assert.ok(report.results.length <= 10);
  assert.ok(report.results.length >= 1);
  const ali = report.results.find((row) => row.supplier === "AliExpress");
  assert.ok(ali);
  assert.equal(ali.buyPrice, 8);
  assert.equal(ali.score.suggested, true);
  assert.equal(ali.draftAllowed, true);
  assert.ok(ali.score.breakdown.every((part) => typeof part.points === "number"));
  const disconnected = report.sources.filter((source) => ["Walmart", "Amazon PA-API", "TikTok Shop", "Web search"].includes(source.source));
  assert.ok(disconnected.every((source) => source.status === "not connected"));
  assert.ok(disconnected.every((source) => source.detail));
});

test("a blocked item page can draft the product this server already read", () => {
  rememberFinds([{
    supplier: "AliExpress",
    id: "1001",
    title: "Silicone spatula",
    url: "https://www.aliexpress.com/item/1001.html",
    buyPrice: 3.25,
    image: "https://cdn.example/spatula.jpg",
  }]);
  const offer = recallFind({ supplier: "AliExpress", id: "1001", url: null });
  const made = buildDropshipDraft(offer, { tenantId: "tenant-1", sku: "OD-RECENT" });
  assert.equal(made.row.title, "Silicone spatula");
  assert.equal(made.row.price, 0);
  assert.equal(made.row.cost, 3.25);
  assert.equal(made.row.status, "draft");
  assert.equal(recallFind({ supplier: "Walmart", id: "1001" }), null);
});

test("the migration only allows draft supplier orders and does not rewrite sell prices", () => {
  const sql = fs.readFileSync(path.join(__dirname, "../supabase/migrations/202612080001_outpost_dropship.sql"), "utf8");
  assert.match(sql, /check \(status in \('draft'\)\)/);
  assert.equal(/status in \('draft', 'placed'\)/.test(sql), false);
  assert.equal(/update\s+public\.products/i.test(sql), false);
  assert.match(sql, /outpost-dropship-monitor-6h/);
  assert.match(sql, /dropship_cron_secret/);
});

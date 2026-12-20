const test = require("node:test");
const assert = require("node:assert/strict");
const finder = require("../lib/sourcingFinder");
const { scanTrending, searchCheapestSources, searchSearx } = require("../lib/sourcingService");
const { makeBuyListEntry, mergeBuyListEntry } = require("../lib/sourcingBuyList");

test("trend candidates combine Google daily trends and recent eBay order sales, excluding other marketplaces", () => {
  const now = Date.parse("2026-12-12T12:00:00Z");
  const orders = [
    { marketplace: "ebay", sold_at: "2026-12-10T12:00:00Z", order_items: [{ title: "LEGO Star Wars X-Wing 75355", quantity: 2 }] },
    { marketplace: "ebay", sold_at: "2026-11-01T12:00:00Z", order_items: [{ title: "LEGO Star Wars X-Wing 75355", quantity: 1 }] },
    { marketplace: "etsy", sold_at: "2026-12-11T12:00:00Z", order_items: [{ title: "LEGO Star Wars X-Wing 75355", quantity: 50 }] },
  ];
  const candidates = finder.buildTrendCandidates({ orders, googleItems: [{ term: "LEGO Star Wars X-Wing 75355", traffic: "10K+", trafficNumber: 10000 }], now });
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].recentSold, 2);
  assert.equal(candidates[0].previousSold, 1);
  assert.equal(candidates[0].salesGrowth, 1);
  assert.equal(candidates[0].googleTrend.traffic, "10K+");
  assert.ok(candidates[0].trendScore > 0);
});

test("trend scanner uses injected verified sold comps and ranks by their evidence", async () => {
  const output = await scanTrending({
    orders: [], googleItems: [{ term: "Pokemon Elite Trainer Box", traffic: "5K+", trafficNumber: 5000 }], now: Date.parse("2026-12-12T12:00:00Z"),
    fetchComps: async (query) => ({ provider: "fixture eBay sold comps", count: 8, range: { midpoint: 42.5 }, sourceUrls: ["https://www.ebay.com/sch/i.html?_nkw=fixture"] }),
  });
  assert.equal(output[0].soldComps.median, 42.5);
  assert.equal(output[0].soldComps.count, 8);
  assert.equal(output[0].soldComps.provider, "fixture eBay sold comps");
  assert.equal(output[0].rank, 1);
});

test("search result parsing never invents a price or treats missing shipping as free", () => {
  const missing = finder.normalizeSearchResult({ title: "Useful item", url: "https://shop.example/item", content: "A lovely product in stock" }, "SearXNG");
  assert.equal(missing.price, null);
  assert.equal(missing.shippingCost, null);
  const evidenced = finder.normalizeSearchResult({ title: "Useful item $19.99", url: "https://shop.example/item", content: "Price $19.99, free shipping" }, "SearXNG");
  assert.equal(evidenced.price, 19.99);
  assert.equal(evidenced.shippingCost, 0);
  assert.match(evidenced.priceEvidence, /verify/);
  const unsafe = finder.normalizeSearchResult({ title: "Fake", url: "http://shop.example/item", content: "$1.00" }, "SearXNG");
  assert.equal(unsafe, null);
  const currencyUnknown = finder.normalizeSearchResult({ title: "Ali listing", url: "https://aliexpress.com/item/1", price: 10, source: "AliExpress", kind: "supplier" }, "AliExpress");
  assert.equal(currencyUnknown.price, null);
});

test("profit estimates require verified sold median, source price and known shipping", () => {
  assert.equal(finder.estimateProfit({ soldMedian: 40, sourcePrice: 10, shippingCost: null }), null);
  assert.equal(finder.estimateProfit({ soldMedian: null, sourcePrice: 10, shippingCost: 0 }), null);
  const profit = finder.estimateProfit({ soldMedian: 40, sourcePrice: 10, shippingCost: 2 });
  assert.equal(profit.sourceLandedCost, 12);
  assert.equal(profit.ebayFees, 6.4);
  assert.equal(profit.netProfit, 15.1);
});

test("source offers rank known landed cost first and withhold profit if source shipping is unknown", () => {
  const rows = finder.rankOffers([
    { source: "unknown ship", title: "Item unknown shipping", url: "https://shop.example/1", price: 8, currency: "USD" },
    { source: "known landed", title: "Item with free shipping", url: "https://shop.example/2", price: 11, currency: "USD", freeShipping: true },
  ], 30);
  assert.equal(rows[0].source, "known landed");
  assert.equal(rows[0].estimatedProfit.sourceLandedCost, 11);
  assert.equal(rows[1].estimatedProfit, null);
  assert.equal(finder.rankOffers([{ title: "EUR", url: "https://shop.example/eu", price: 8, currency: "EUR", shippingCost: 0 }], 30)[0].price, null);
});

test("SearXNG result parser accepts only secure links and keeps absent prices unknown", () => {
  const results = finder.parseSearxResults({ results: [
    { title: "Store listing $5.99", url: "https://shop.example/p", content: "Free shipping" },
    { title: "Unsafe", url: "javascript:alert(1)", content: "$1" },
  ] });
  assert.equal(results.length, 1);
  assert.equal(results[0].price, 5.99);
  assert.equal(results[0].shippingCost, 0);
});

test("cheapest-source aggregator uses inline supplier fixtures and real comp inputs only", async () => {
  const report = await searchCheapestSources("LEGO X-Wing", {
    env: {},
    fetchComps: async () => ({ count: 5, provider: "fixture", range: { midpoint: 50 } }),
    supplierSearchers: [async () => [{ source: "Fixture API", status: "ok", detail: "one result", items: [
      { source: "Fixture Store", title: "LEGO X-Wing set", url: "https://shop.example/xwing", price: 20, currency: "USD", shippingCost: 0 },
    ] }]],
  });
  assert.equal(report.soldComps.median, 50);
  assert.equal(report.offers.length, 1);
  assert.equal(report.offers[0].estimatedProfit.sourceLandedCost, 20);
  assert.equal(report.offers[0].estimatedProfit.netProfit, 15.58);
  assert.equal(report.offers[0].url, "https://shop.example/xwing");
});

test("step lessons can skip a broken search source and rank the configured fallback first", async () => {
  let searchCalls = 0;
  const report = await searchCheapestSources("Fixture product", {
    env: { SEARXNG_URL: "https://search.example" },
    skipSources: ["SearXNG"],
    preferredSources: ["Backup Store"],
    supplierSearchers: [async () => {
      searchCalls++;
      return [{ source: "Fixture API", status: "ok", items: [
        { source: "Primary Store", title: "Primary", url: "https://shop.example/primary", price: 10, currency: "USD", shippingCost: 0 },
        { source: "Backup Store", title: "Fallback", url: "https://shop.example/fallback", price: 12, currency: "USD", shippingCost: 0 },
      ] }];
    }],
    fetchImpl: async () => { throw new Error("a source skipped by a lesson must not be called"); },
  });
  assert.equal(searchCalls, 1);
  assert.equal(report.offers[0].source, "Backup Store");
  assert.equal(report.sources.find((source) => source.status === "skipped_by_lesson").source, "searxng");
});

test("one-tap buy-list additions save ideas without buying and deduplicate the same source", () => {
  const made = makeBuyListEntry({ title: "LEGO X-Wing", source: "Store", sourceUrl: "https://shop.example/x", price: 19.5, shippingCost: null, soldMedian: 50 }, () => new Date("2026-12-12T00:00:00Z"));
  assert.equal(made.error, undefined);
  assert.equal(made.item.purchased, false);
  assert.equal(made.item.price, 19.5);
  assert.equal(made.item.shippingCost, null);
  assert.equal(mergeBuyListEntry([], made.item).items.length, 1);
  const duplicate = mergeBuyListEntry([made.item], { ...made.item, id: "new-id" });
  assert.equal(duplicate.duplicate, true);
  assert.equal(duplicate.items[0].id, made.item.id);
  assert.match(makeBuyListEntry({ title: "bad link", sourceUrl: "javascript:alert(1)" }).error, /HTTPS/);
});

test("SearXNG search uses configured endpoint and includes query as URL parameters", async () => {
  let requested;
  const rows = await searchSearx("Pikachu plush", {
    env: { SEARXNG_URL: "https://search.example" },
    fetchImpl: async (url) => { requested = new URL(url); return { ok: true, json: async () => ({ results: [{ title: "Pikachu plush $12", url: "https://shop.example/pika", content: "Free shipping" }] }) }; },
  });
  assert.equal(requested.pathname, "/search");
  assert.equal(requested.searchParams.get("format"), "json");
  assert.match(requested.searchParams.get("q"), /Pikachu plush/);
  assert.equal(rows[0].price, 12);
});

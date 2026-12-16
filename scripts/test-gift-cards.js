"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { FEEDS, readFeed } = require("../lib/giftCards/read");
const { parseDeal, parseFeed, safeHttpUrl } = require("../lib/giftCards/parse");
const { rankDeals } = require("../lib/giftCards/rank");
const { REFRESH_MS, updateGiftCardDeals } = require("../lib/giftCards/cache");

const fixture = (name) => fs.readFileSync(path.join(__dirname, "fixtures", name), "utf8");
const NOW = Date.parse("2026-07-01T12:00:00.000Z");
const sampleDeals = [
  ...parseFeed(fixture("gift-cards-slickdeals-search.rss"), { feedId: FEEDS[0].id, feedUrl: FEEDS[0].url, now: NOW }),
  ...parseFeed(fixture("gift-cards-slickdeals-popular.rss"), { feedId: FEEDS[1].id, feedUrl: FEEDS[1].url, now: NOW }),
  ...parseFeed(fixture("gift-cards-doctor-credit.rss"), { feedId: FEEDS[2].id, feedUrl: FEEDS[2].url, now: NOW }),
];

function tempCache() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gift-card-deals-"));
  return { dir, file: path.join(dir, "cache.json"), cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test("only the three requested free RSS sources are configured and read with fetchPageRetry", async () => {
  assert.deepEqual(FEEDS.map((feed) => feed.url), [
    "https://slickdeals.net/newsearch.php?q=gift+card&searcharea=deals&searchin=first&rss=1",
    "https://slickdeals.net/newsearch.php?q=gift+card&searcharea=deals&searchin=first&rss=1&mode=popdeals",
    "https://www.doctorofcredit.com/category/gift-cards/feed/",
  ]);
  let calls = 0;
  const result = await readFeed(FEEDS[0], { now: NOW, fetchPageRetry: async (url, options, retry) => {
    calls += 1; assert.equal(url, FEEDS[0].url); assert.equal(retry.tries, 1);
    return { ok: true, text: fixture("gift-cards-slickdeals-search.rss"), url, status: 200 };
  } });
  assert.equal(calls, 1);
  assert.equal(result.ok, true);
  assert.equal(result.deals.length, 4);
});

test("the example dollar offers use the nearest gift-card value and explicit paid price", () => {
  const byBrand = Object.fromEntries(sampleDeals.map((deal) => [deal.brand, deal]));
  for (const brand of ["Sony PlayStation Store", "Lowe's"]) {
    assert.equal(byBrand[brand].faceValue, 100);
    assert.equal(byBrand[brand].price, 90);
    assert.equal(byBrand[brand].discountPercent, 10);
    assert.equal(byBrand[brand].seller, "Newegg");
  }
  assert.equal(byBrand["Tractor Supply Company"].faceValue, 100);
  assert.equal(byBrand["Tractor Supply Company"].price, 85);
  assert.equal(byBrand["Tractor Supply Company"].discountPercent, 15);
  assert.equal(byBrand["Tractor Supply Company"].seller, "egifter");
  assert.equal(byBrand.Amtrak.faceValue, 120);
  assert.equal(byBrand.Amtrak.price, 100);
  assert.equal(byBrand.Amtrak.moneyOff, 20);
});

test("percent tiers, bonus cards, cash back, and non-deals stay distinct", () => {
  const hotel = sampleDeals.find((deal) => deal.brand === "Hotels.com");
  assert.equal(hotel.type, "money-off");
  assert.equal(hotel.discountPercent, 15);
  assert.equal(hotel.minSpend, 300);
  assert.equal(hotel.price, null);
  assert.equal(hotel.faceValue, null);
  assert.equal(hotel.needsPostCheck, false);
  const bonus = sampleDeals.find((deal) => deal.brand === "Duluth Trading");
  assert.equal(bonus.type, "bonus-card");
  assert.equal(bonus.bonusPercent, 25);
  assert.equal(bonus.minSpend, 100);
  assert.equal(bonus.discountPercent, null);
  assert.equal(sampleDeals.some((deal) => /Settlement Survival|Stop&Shop/i.test(deal.title)), false);
  assert.equal(sampleDeals.find((deal) => deal.brand === "Walmart").type, "points-cashback");
});

test("unclear offers show check-the-post without a guessed amount; links allow only HTTP(S)", () => {
  const deal = parseDeal({ title: "Amazon Gift Card special deal", link: "javascript:alert(1)" }, { feedId: "sample", feedUrl: "https://example.test/rss", now: NOW });
  assert.equal(deal.needsPostCheck, true);
  assert.equal(deal.price, null);
  assert.equal(deal.faceValue, null);
  assert.equal(deal.moneyOff, null);
  assert.equal(deal.url, null);
  assert.equal(safeHttpUrl("data:text/html,hi"), null);
  assert.equal(safeHttpUrl("https://user:pass@example.com"), null);
  assert.equal(safeHttpUrl("http://example.com/post"), "http://example.com/post");
});

test("ranking puts money-off deals first, separates bonuses and rewards, and moves stale or expired deals under Older", () => {
  const parsed = [...sampleDeals, parseDeal({ title: "Best Buy $90 $100 Gift Card; expires May 1, 2026", link: "https://example.com/expired", pubDate: "Tue, 30 Jun 2026 12:00:00 GMT" }, { feedId: "test", feedUrl: "https://example.com", now: NOW })];
  const ranked = rankDeals(parsed, { now: NOW });
  assert.equal(ranked.moneyOff[0].brand, "Amtrak");
  assert.equal(ranked.bonusCards[0].brand, "Duluth Trading");
  assert.equal(ranked.pointsOrCashback[0].brand, "Walmart");
  assert.ok(ranked.older.some((deal) => deal.brand === "Target"));
  assert.ok(ranked.older.some((deal) => deal.brand === "Best Buy" && deal.expired));
  assert.ok(ranked.moneyOff.every((deal) => !deal.expired && !deal.older));
});

test("feed cache calls each feed once per six hours and preserves last-good results when a source fails", async () => {
  const temp = tempCache();
  const feeds = FEEDS.slice(0, 2);
  const calls = Object.fromEntries(feeds.map((feed) => [feed.id, 0]));
  const fetchFeed = async (feed, { now }) => {
    calls[feed.id] += 1;
    if (feed.id === "slickdeals-popular" && calls[feed.id] > 1) return { ok: false, error: "HTTP 503", checkedAt: new Date(now).toISOString() };
    return { ok: true, deals: sampleDeals.filter((deal) => deal.feedId === feed.id), checkedAt: new Date(now).toISOString() };
  };
  try {
    const first = await updateGiftCardDeals({ now: NOW, file: temp.file, feeds, fetchFeed });
    assert.equal(calls[feeds[0].id], 1); assert.equal(calls[feeds[1].id], 1);
    const cached = await updateGiftCardDeals({ now: NOW + 5 * 3600000, file: temp.file, feeds, fetchFeed });
    assert.equal(calls[feeds[0].id], 1); assert.equal(calls[feeds[1].id], 1);
    assert.deepEqual(cached.moneyOff, first.moneyOff);
    const afterFailure = await updateGiftCardDeals({ now: NOW + REFRESH_MS, file: temp.file, feeds, fetchFeed });
    assert.equal(calls[feeds[0].id], 2); assert.equal(calls[feeds[1].id], 2);
    assert.equal(afterFailure.feeds.find((feed) => feed.id === "slickdeals-popular").status, "failed");
    assert.equal(afterFailure.feeds.find((feed) => feed.id === "slickdeals-popular").lastGoodAt, new Date(NOW).toISOString());
    assert.deepEqual(afterFailure.moneyOff, first.moneyOff);
  } finally { temp.cleanup(); }
});

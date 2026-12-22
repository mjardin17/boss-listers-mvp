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
const NOW = Date.parse("2026-12-17T12:00:00.000Z");
const sampleDeals = FEEDS.flatMap((feed) => parseFeed(fixture(`gift-cards-${feed.id}.rss`), {
  feedId: feed.id, feedUrl: feed.url, sourceName: feed.label, now: NOW,
}));

function tempCache() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gift-card-deals-"));
  return { dir, file: path.join(dir, "cache.json"), cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test("only the six approved general publisher feeds are read with fetchPageRetry", async () => {
  assert.deepEqual(FEEDS.map((feed) => feed.url), [
    "https://dannydealguru.com/feed/",
    "https://frequentmiler.com/feed/",
    "https://milestomemories.com/feed/full",
    "https://hip2save.com/feed/",
    "https://www.dealnews.com/?rss=1",
    "https://www.doctorofcredit.com/feed/",
  ]);
  let calls = 0;
  const result = await readFeed(FEEDS[0], { now: NOW, fetchPageRetry: async (url, options, retry) => {
    calls += 1; assert.equal(url, FEEDS[0].url); assert.equal(retry.tries, 1);
    return { ok: true, text: fixture("gift-cards-danny-deal-guru.rss"), url, status: 200 };
  } });
  assert.equal(calls, 1);
  assert.equal(result.ok, true);
  assert.equal(result.deals.length, 2);
  assert.equal(result.deals[0].sourceName, "Danny the Deal Guru");
});

test("new price examples parse their stated values and discounts without guessing", () => {
  const byTitle = Object.fromEntries(sampleDeals.map((deal) => [deal.title, deal]));
  const inkind = byTitle["Costco: inKind $100 E-Gift Cards for $64.99 (Save 35% at Over 11,000 Restaurants)"];
  assert.equal(inkind.brand, "inKind"); assert.equal(inkind.faceValue, 100); assert.equal(inkind.price, 64.99); assert.equal(inkind.discountPercent, 35);
  const albertsons = byTitle["$100 Albertsons Companies eGift Card Just $90 - Today ONLY"];
  assert.equal(albertsons.faceValue, 100); assert.equal(albertsons.price, 90); assert.equal(albertsons.discountPercent, 10);
  const instacart = byTitle["[OOS] Amazon: $100 Instacart eGiftcard For $85 (Limit 5)"];
  assert.equal(instacart.brand, "Instacart"); assert.equal(instacart.faceValue, 100); assert.equal(instacart.price, 85); assert.equal(instacart.discountPercent, 15); assert.equal(instacart.soldOut, true);
  const office = byTitle["Office Depot/OfficeMax: Buy $300+ Visa Gift Cards, Save $15"];
  assert.equal(office.type, "money-off"); assert.equal(office.minSpend, 300); assert.equal(office.fixedSavings, 15); assert.equal(office.discountPercent, 5); assert.equal(office.price, null);
  const dollarGeneral = byTitle["Dollar General Gift Card Sale: 20% Off DoorDash, GameStop & More"];
  assert.equal(dollarGeneral.brand, null); assert.equal(dollarGeneral.seller, "Dollar General"); assert.equal(dollarGeneral.discountPercent, 20);
});

test("cash back, bonuses, DealNews unknowns, expired offers, and fee waivers stay distinct", () => {
  const starbucks = sampleDeals.find((deal) => deal.title.startsWith("Buy $25 Starbucks"));
  assert.equal(starbucks.type, "points-cashback"); assert.equal(starbucks.discountPercent, null); assert.equal(starbucks.price, null);
  const lidl = sampleDeals.find((deal) => deal.title.startsWith("Lidl:"));
  assert.equal(lidl.type, "bonus-card"); assert.equal(lidl.minSpend, 100); assert.equal(lidl.bonusAmount, 20); assert.equal(lidl.expired, true);
  const dealNews = sampleDeals.find((deal) => deal.sourceName === "DealNews");
  assert.equal(dealNews.needsPostCheck, true); assert.equal(dealNews.price, null); assert.equal(dealNews.faceValue, null);
  assert.equal(dealNews.url, "https://www.dealnews.com/example-sale/?ref=original&deal=gc%2Fone");
  assert.equal(dealNews.sourceName, "DealNews");
  assert.equal(sampleDeals.some((deal) => /Meta AI Glasses|No Purchase Fee/i.test(deal.title)), false);
});

test("unclear offers show check-the-post without numeric guesses; URLs allow HTTP(S) only", () => {
  const deal = parseDeal({ title: "Amazon Gift Card Sale", link: "javascript:alert(1)" }, { feedId: "sample", feedUrl: "https://example.test/rss", now: NOW });
  assert.equal(deal.needsPostCheck, true); assert.equal(deal.price, null); assert.equal(deal.faceValue, null); assert.equal(deal.moneyOff, null); assert.equal(deal.url, null);
  assert.equal(safeHttpUrl("data:text/html,hi"), null); assert.equal(safeHttpUrl("https://user:pass@example.com"), null);
  assert.equal(safeHttpUrl("http://example.com/post"), "http://example.com/post");
});

test("rank excludes sold-out from live deals and places stale, expired, and out-of-stock posts under Older", () => {
  const ranked = rankDeals(sampleDeals, { now: NOW });
  assert.equal(ranked.moneyOff.find((deal) => deal.soldOut), undefined);
  assert.ok(ranked.older.some((deal) => deal.soldOut && deal.brand === "Instacart"));
  assert.ok(ranked.older.some((deal) => deal.brand === "Lidl" && deal.expired));
  assert.ok(ranked.pointsOrCashback.some((deal) => deal.brand === "Starbucks"));
  assert.ok(ranked.older.some((deal) => deal.brand === "Lidl" && deal.type === "bonus-card"));
  assert.equal(ranked.moneyOff[0].brand, "inKind");
  assert.ok(ranked.older.some((deal) => deal.brand === "Albertsons Companies" && deal.expired), "a Today ONLY deal is not live two days later");
  const old = parseDeal({ title: "Best Buy $90 $100 Gift Card", link: "https://example.com/old", pubDate: "Mon, 01 Jun 2026 12:00:00 GMT" }, { feedId: "test", feedUrl: "https://example.com", now: NOW });
  assert.ok(rankDeals([old], { now: NOW }).older.length === 1);
});

test("each feed is fetched at most once in six hours and failed sources retain last-good results", async () => {
  const temp = tempCache();
  const feeds = FEEDS.slice(0, 2);
  const calls = Object.fromEntries(feeds.map((feed) => [feed.id, 0]));
  const fetchFeed = async (feed, { now }) => {
    calls[feed.id] += 1;
    if (feed.id === "frequent-miler" && calls[feed.id] > 1) return { ok: false, error: "HTTP 503", checkedAt: new Date(now).toISOString() };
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
    assert.equal(afterFailure.feeds.find((feed) => feed.id === "frequent-miler").status, "failed");
    assert.equal(afterFailure.feeds.find((feed) => feed.id === "frequent-miler").lastGoodAt, new Date(NOW).toISOString());
    assert.deepEqual(afterFailure.moneyOff, first.moneyOff);
  } finally { temp.cleanup(); }
});

const live = (title, pubDate = "Wed, 16 Dec 2026 12:00:00 GMT", description = "") => parseDeal({ title, description, link: "https://example.com/post", pubDate }, { feedId: "t", feedUrl: "https://example.com", now: NOW });

test("'$15 Off $300' is savings and a minimum spend, never a $300 price", () => {
  const deal = live("Office Depot Visa Gift Cards Discount: $15 Off $300 Plus 5X Rewards (Dec 6-19)");
  assert.equal(deal.price, null); assert.equal(deal.fixedSavings, 15); assert.equal(deal.minSpend, 300); assert.equal(deal.discountPercent, 5);
});

test("the seller is the shop named first, and 'at Over 11,000 Restaurants' is not a shop", () => {
  assert.equal(live("Costco: inKind $100 E-Gift Cards for $64.99 (Save 35% at Over 11,000 Restaurants)").seller, "Costco");
  const lowes = live("$90: Lowe's $100 Gift Card (Email Delivery) at Newegg");
  assert.equal(lowes.seller, "Newegg"); assert.equal(lowes.brand, "Lowe's"); assert.equal(lowes.price, 90); assert.equal(lowes.faceValue, 100); assert.equal(lowes.discountPercent, 10);
});

test("a deal stays live through its last day", () => {
  const deal = live("Lidl: Buy $100 in Gift Cards, Get $20 in Grocery Savings (Dec 9-17)");
  assert.equal(deal.expired, false);
});

test("a percent found only in the post body is never shown as the discount", () => {
  const deal = live("Amazon Gift Card Sale for Lowe\u2019s, Starbucks & Many More", undefined, "Our readers also saved 40% off shoes.");
  assert.equal(deal.discountPercent, null); assert.equal(deal.needsPostCheck, true);
  assert.match(deal.title, /Lowe\u2019s/);
});

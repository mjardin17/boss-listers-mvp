"use strict";
// tests/videoStatsJoin.test.js — Shelfline stats joined to the scoreboard by draftId
const { test } = require("node:test");
const assert = require("node:assert/strict");

const {
  aggregateStatsByDraft,
  hasStats,
  clickToSaleRate,
  ratePercent,
  bestVideoByViews,
  bestVideoBySales,
  joinStatsToVideos,
} = require("../lib/videoStatsJoin");
const { buildVideoScoreboard } = require("../lib/videoScoreboard");

const now = new Date("2026-12-22T19:00:00Z");

const drafts = [
  {
    id: "d-1",
    title: "Card binder short",
    channel: { name: "Cards", niche: "cards" },
    format: "short",
    status: "published",
    publishedAt: "2026-12-15T23:00:00Z",
    trackedLink: { code: "v_aaaaaaaa", shortUrl: "https://boss.example/api/v/v_aaaaaaaa" },
    items: [{ id: "i-1", sku: "PKM-1", title: "Card binder short", lane: "trading_cards" }],
  },
  {
    id: "d-2",
    title: "Diecast garage short",
    channel: { name: "Diecast", niche: "diecast" },
    format: "short",
    status: "published",
    publishedAt: "2026-12-16T15:00:00Z",
    trackedLink: { code: "v_bbbbbbbb", shortUrl: "https://boss.example/api/v/v_bbbbbbbb" },
    items: [{ id: "i-2", sku: "HW-1", title: "Diecast garage short", lane: "diecast" }],
  },
];

const stats = [
  { draftId: "d-1", site: "youtube", views: 400, likes: 20, comments: 3, watchTimeSeconds: 3000, link: "https://yt/a" },
  { draftId: "d-1", site: "instagram", views: 100, likes: 5, comments: 1, watchTimeSeconds: 500, link: "https://ig/b" },
  { draftId: "d-2", site: "tiktok", views: 90, likes: 4, comments: 0, watchTimeSeconds: 350, link: "https://tt/c" },
];

test("aggregateStatsByDraft sums views, likes, comments and watch time per draft", () => {
  const agg = aggregateStatsByDraft(stats);
  assert.equal(hasStats(agg.get("d-1")), true);
  assert.equal(agg.get("d-1").views, 500);
  assert.equal(agg.get("d-1").likes, 25);
  assert.equal(agg.get("d-1").comments, 4);
  assert.equal(agg.get("d-1").watchTimeSeconds, 3500);
  assert.deepEqual(agg.get("d-1").sites.sort(), ["instagram", "youtube"]);
  assert.equal(hasStats(agg.get("missing")), false);
});

test("click-to-sale rate is sales divided by views, only when views are known", () => {
  assert.equal(clickToSaleRate(12, 500), 0.024);
  assert.equal(clickToSaleRate(0, 500), 0);
  assert.equal(clickToSaleRate(12, null), null);
  assert.equal(clickToSaleRate(12, 0), null);
  assert.equal(ratePercent(0.024), "2.4%");
  assert.equal(ratePercent(null), null);
});

test("joinStatsToVideos fills views/likes/comments and nulls when there are no stats", () => {
  const base = [
    { draftId: "d-1", title: "Card binder short", salesCount: 12, revenue: 240, clicks: 19 },
    { draftId: "d-2", title: "Diecast garage short", salesCount: 0, revenue: 0, clicks: null },
    { draftId: "d-3", title: "No stats at all", salesCount: 0, revenue: 0, clicks: null },
  ];
  const joined = joinStatsToVideos(base, stats);
  const d1 = joined.find((v) => v.draftId === "d-1");
  assert.equal(d1.views, 500);
  assert.equal(d1.likes, 25);
  assert.equal(d1.comments, 4);
  assert.equal(d1.watchTimeSeconds, 3500);
  assert.equal(d1.clickToSaleRate, 0.024);
  assert.deepEqual(d1.sites.sort(), ["instagram", "youtube"]);

  const d3 = joined.find((v) => v.draftId === "d-3");
  assert.equal(d3.views, null);
  assert.equal(d3.likes, null);
  assert.equal(d3.comments, null);
  assert.equal(d3.clickToSaleRate, null);
});

test("best video by views and best by sales, each with its sample size", () => {
  const base = [
    { draftId: "d-1", title: "Card binder short", salesCount: 12, revenue: 240 },
    { draftId: "d-2", title: "Diecast garage short", salesCount: 3, revenue: 60 },
    { draftId: "d-3", title: "No stats at all", salesCount: 0, revenue: 0 },
  ];
  const joined = joinStatsToVideos(base, stats);
  const byViews = bestVideoByViews(joined);
  assert.equal(byViews.draftId, "d-1");
  assert.equal(byViews.views, 500);
  assert.equal(byViews.sampleSize, 2); // only 2 videos have real views
  const bySales = bestVideoBySales(joined);
  assert.equal(bySales.draftId, "d-1");
  assert.equal(bySales.revenue, 240);
  assert.equal(bySales.sampleSize, 3); // all videos count as the sales sample
  assert.equal(bestVideoByViews([{ draftId: "x", views: null }]), null);
  assert.equal(bestVideoBySales([{ draftId: "x", salesCount: 0 }]), null);
});

test("buildVideoScoreboard joins Shelfline stats and exposes side-by-side winners", () => {
  const orders = [
    {
      id: "o1",
      order_status: "paid",
      total_price: 24,
      sold_at: "2026-12-16T01:00:00Z",
      utm_source: "Cards",
      utm_medium: "video",
      utm_campaign: "d-1",
      order_items: [{ sku: "PKM-1", quantity: 1, unit_price: 24 }],
    },
    {
      id: "o2",
      order_status: "paid",
      total_price: 20,
      sold_at: "2026-12-16T02:00:00Z",
      utm_source: "Cards",
      utm_medium: "video",
      utm_campaign: "d-1",
      order_items: [{ sku: "PKM-1", quantity: 1, unit_price: 20 }],
    },
  ];
  const board = buildVideoScoreboard({ drafts, orders, links: [], stats, now });
  const d1 = board.videos.find((v) => v.draftId === "d-1");
  assert.equal(d1.views, 500);
  assert.equal(d1.likes, 25);
  assert.equal(d1.comments, 4);
  assert.equal(d1.salesCount, 2);
  assert.equal(d1.clickToSaleRate, 0.004); // 2 sales / 500 views
  const d2 = board.videos.find((v) => v.draftId === "d-2");
  assert.equal(d2.views, 90);
  assert.equal(d2.clickToSaleRate, 0);

  assert.equal(board.totals.totalViews, 590);
  assert.equal(board.highlights.bestVideoByViews.draftId, "d-1");
  assert.equal(board.highlights.bestVideoByViews.sampleSize, 2);
  assert.equal(board.highlights.bestVideoBySales.draftId, "d-1");
  assert.equal(board.highlights.bestVideoBySales.revenue, 44);
  assert.equal(board.highlights.bestVideoBySales.sampleSize, 2);
});

test("buildVideoScoreboard without stats keeps everything null and says no views yet", () => {
  const board = buildVideoScoreboard({ drafts, orders: [], links: [], now });
  assert.equal(board.videos[0].views, null);
  assert.equal(board.totals.totalViews, null);
  assert.equal(board.highlights.bestVideoByViews.notEnoughData, true);
  assert.equal(board.highlights.bestVideoByViews.label, "No views counted yet");
  assert.equal(board.highlights.bestVideoBySales.notEnoughData, true);
});

"use strict";
// tests/buddyVideoStats.test.js — Buddy answers "how are my videos doing"
// with the top three videos and the one thing to do next (real data only)
const { test } = require("node:test");
const assert = require("node:assert/strict");

const { resolvePage } = require("../lib/buddy/navigation");
const { loadTsModule } = require("../scripts/helpers/load-ts");
const tools = loadTsModule("lib/buddy/tools.ts");

function cardDraft(id, title, views, salesOrders) {
  return { id, title, views, salesOrders };
}

test("Buddy navigation: 'video stats' and 'how are my videos doing' point at the scoreboard", () => {
  const stats = resolvePage("video stats");
  assert.equal(stats.path, "/video-scoreboard");
  const doing = resolvePage("how are my videos doing");
  assert.equal(doing.path, "/video-scoreboard");
});

test("video_suggestions reads out top three by views and one thing to do next", async () => {
  const drafts = [
    { id: "a", title: "Binder checklist short", channel: { name: "Cards" }, format: "short", status: "published" },
    { id: "b", title: "Tracker short", channel: { name: "Cards" }, format: "short", status: "published" },
    { id: "c", title: "Labels short", channel: { name: "Home" }, format: "short", status: "published" },
    { id: "d", title: "Planner short", channel: { name: "Home" }, format: "short", status: "published" },
  ];
  const stats = [
    { draftId: "a", site: "youtube", views: 900, likes: 10, comments: 2, watchTimeSeconds: 500 },
    { draftId: "b", site: "youtube", views: 1500, likes: 20, comments: 4, watchTimeSeconds: 900 },
    { draftId: "c", site: "tiktok", views: 400, likes: 5, comments: 1, watchTimeSeconds: 120 },
    { draftId: "d", site: "tiktok", views: 700, likes: 8, comments: 0, watchTimeSeconds: 300 },
  ];
  const orders = [
    { id: "o1", order_status: "paid", total_price: 10, sold_at: "2026-12-20T00:00:00Z", utm_source: "Cards", utm_medium: "video", utm_campaign: "b", order_items: [{ sku: "s", quantity: 1, unit_price: 10 }] },
    { id: "o2", order_status: "paid", total_price: 10, sold_at: "2026-12-20T01:00:00Z", utm_source: "Cards", utm_medium: "video", utm_campaign: "b", order_items: [{ sku: "s", quantity: 1, unit_price: 10 }] },
  ];
  const out = await tools.runTool("video_suggestions", {}, {
    listProducts: async () => [],
    listOrders: async () => orders,
    listVideoDrafts: async () => drafts,
    listVideoLinks: async () => [],
    listShelflineStats: async () => stats,
    now: () => Date.parse("2026-12-22T12:00:00Z"),
  });
  const r = out.result;
  assert.ok(Array.isArray(r.topByViews) && r.topByViews.length === 3, "top three by views");
  assert.equal(r.topByViews[0].title, "Tracker short");
  assert.equal(r.topByViews[0].views, 1500);
  assert.ok(Array.isArray(r.topBySales) && r.topBySales.length === 1);
  assert.equal(r.topBySales[0].title, "Tracker short");
  assert.match(r.nextAction, /Keep posting|at least 5 sales|group/i);
  assert.match(r.summary, /Top 3 by views: 1\) Tracker short — 1,500 views/i);
  assert.match(r.summary, /One thing to do next:/i);
  assert.equal(out.links[0].path, "/video-scoreboard");
});

test("video_suggestions says no stats yet when Shelfline is not connected", async () => {
  const out = await tools.runTool("video_suggestions", {}, {
    listProducts: async () => [],
    listOrders: async () => [],
    listVideoDrafts: async () => [
      { id: "a", title: "One video", channel: { name: "Cards" }, format: "short", status: "published" },
    ],
    listVideoLinks: async () => [],
    listShelflineStats: async () => [],
    now: () => Date.parse("2026-12-22T12:00:00Z"),
  });
  const r = out.result;
  assert.deepEqual(r.topByViews, []);
  assert.deepEqual(r.topBySales, []);
  assert.match(r.nextAction, /No views counted yet — connect Shelfline/i);
  assert.match(r.summary, /No video stats yet\./i);
});

"use strict";
// tests/videoLearnLoop.test.js — rules-only learn loop + Buddy video_suggestions tool
const { test } = require("node:test");
const assert = require("node:assert/strict");

const { buildVideoScoreboard } = require("../lib/videoScoreboard");
const {
  MIN_GROUP_SALES,
  analyzeVideoScoreboard,
  formatSuggestionsForBuddy,
} = require("../lib/videoLearnLoop");
const { loadTsModule } = require("../scripts/helpers/load-ts");
const tools = loadTsModule("lib/buddy/tools.ts");

function makeOrder(id, draftId, price, soldAt) {
  return {
    id,
    order_status: "paid",
    total_price: price,
    sold_at: soldAt,
    utm_source: "Cards",
    utm_medium: "video",
    utm_campaign: draftId,
    order_items: [{ sku: "PKM-1", quantity: 1, unit_price: price }],
  };
}

test("learn loop stays quiet when every group has fewer than 5 sales", () => {
  const drafts = [
    {
      id: "d-1",
      title: "Card Short 1",
      channel: { name: "Cards", niche: "cards" },
      format: "short",
      status: "published",
      publishedAt: "2026-12-15T23:00:00Z", // Tuesday 6 PM EST
      items: [{ id: "i1", sku: "PKM-1", title: "Card 1", lane: "trading_cards" }],
    },
  ];
  const orders = [
    makeOrder("o1", "d-1", 20, "2026-12-16T01:00:00Z"),
    makeOrder("o2", "d-1", 20, "2026-12-16T02:00:00Z"),
    makeOrder("o3", "d-1", 20, "2026-12-16T03:00:00Z"),
    makeOrder("o4", "d-1", 20, "2026-12-16T04:00:00Z"),
  ];

  const board = buildVideoScoreboard({ drafts, orders, now: new Date("2026-12-22T12:00:00Z") });
  const analysis = analyzeVideoScoreboard(board);
  assert.equal(MIN_GROUP_SALES, 5);
  assert.equal(analysis.enoughData, false);
  assert.deepEqual(analysis.suggestions, []);
  assert.deepEqual(analysis.bestDaysOverall, []);
  assert.match(formatSuggestionsForBuddy(analysis), /at least 5 sales/i);
});

test("learn loop writes plain suggestion comparing Tuesday evening Cards shorts to weekend ones when group has >= 5 sales", () => {
  const drafts = [
    // 2 Tuesday evening Cards shorts -> 6 sales total (3/video)
    {
      id: "tue-1",
      title: "Tuesday Cards Short 1",
      channel: { name: "Cards", niche: "cards" },
      format: "short",
      status: "published",
      publishedAt: "2026-12-08T23:00:00Z", // Tuesday 6 PM EST
      items: [{ id: "i1", sku: "PKM-1", title: "Card 1", lane: "trading_cards" }],
    },
    {
      id: "tue-2",
      title: "Tuesday Cards Short 2",
      channel: { name: "Cards", niche: "cards" },
      format: "short",
      status: "published",
      publishedAt: "2026-12-15T23:30:00Z", // Tuesday 6:30 PM EST
      items: [{ id: "i2", sku: "PKM-2", title: "Card 2", lane: "trading_cards" }],
    },
    // 2 weekend Cards shorts -> 2 sales total (1/video) => 3x ratio
    {
      id: "sat-1",
      title: "Saturday Cards Short 1",
      channel: { name: "Cards", niche: "cards" },
      format: "short",
      status: "published",
      publishedAt: "2026-12-12T18:00:00Z", // Saturday 1 PM EST
      items: [{ id: "i3", sku: "PKM-3", title: "Card 3", lane: "trading_cards" }],
    },
    {
      id: "sun-1",
      title: "Sunday Cards Short 1",
      channel: { name: "Cards", niche: "cards" },
      format: "short",
      status: "published",
      publishedAt: "2026-12-13T18:00:00Z", // Sunday 1 PM EST
      items: [{ id: "i4", sku: "PKM-4", title: "Card 4", lane: "trading_cards" }],
    },
  ];

  const orders = [
    makeOrder("o1", "tue-1", 30, "2026-12-09T01:00:00Z"),
    makeOrder("o2", "tue-1", 30, "2026-12-09T02:00:00Z"),
    makeOrder("o3", "tue-1", 30, "2026-12-09T03:00:00Z"),
    makeOrder("o4", "tue-2", 30, "2026-12-16T01:00:00Z"),
    makeOrder("o5", "tue-2", 30, "2026-12-16T02:00:00Z"),
    makeOrder("o6", "tue-2", 30, "2026-12-16T03:00:00Z"),
    makeOrder("o7", "sat-1", 25, "2026-12-12T20:00:00Z"),
    makeOrder("o8", "sun-1", 25, "2026-12-13T20:00:00Z"),
  ];

  const board = buildVideoScoreboard({ drafts, orders, now: new Date("2026-12-22T12:00:00Z"), timeZone: "America/New_York" });
  const analysis = analyzeVideoScoreboard(board);

  assert.equal(analysis.enoughData, true);
  assert.ok(analysis.suggestions.length >= 1);
  assert.match(analysis.suggestions[0].text, /Cards shorts posted Tuesday evening sold 3x more than weekend ones/i);
  assert.equal(analysis.bestDaysOverall[0].dayName, "Tuesday");
  assert.equal(analysis.bestDaysByChannel.Cards[0].dayName, "Tuesday");
});

test("Buddy video_suggestions tool returns plain learn-loop suggestions and scoreboard link", async () => {
  const drafts = [
    {
      id: "tue-1",
      title: "Tuesday Cards Short",
      channel: { name: "Cards", niche: "cards" },
      format: "short",
      status: "published",
      publishedAt: "2026-12-15T23:00:00Z",
      items: [{ id: "i1", sku: "PKM-1", title: "Card 1", lane: "trading_cards" }],
    },
    {
      id: "sat-1",
      title: "Saturday Cards Short",
      channel: { name: "Cards", niche: "cards" },
      format: "short",
      status: "published",
      publishedAt: "2026-12-12T18:00:00Z",
      items: [{ id: "i2", sku: "PKM-2", title: "Card 2", lane: "trading_cards" }],
    },
  ];
  const orders = [
    makeOrder("o1", "tue-1", 20, "2026-12-16T01:00:00Z"),
    makeOrder("o2", "tue-1", 20, "2026-12-16T02:00:00Z"),
    makeOrder("o3", "tue-1", 20, "2026-12-16T03:00:00Z"),
    makeOrder("o4", "tue-1", 20, "2026-12-16T04:00:00Z"),
    makeOrder("o5", "tue-1", 20, "2026-12-16T05:00:00Z"),
    makeOrder("o6", "sat-1", 20, "2026-12-12T20:00:00Z"),
  ];

  const out = await tools.runTool(
    "video_suggestions",
    {},
    {
      listProducts: async () => [],
      listOrders: async () => orders,
      listVideoDrafts: async () => drafts,
      listVideoLinks: async () => [],
      now: () => Date.parse("2026-12-22T12:00:00Z"),
    }
  );

  assert.equal(out.result.enoughData, true);
  assert.ok(out.result.suggestions.length >= 1);
  assert.match(out.result.summary, /Tuesday evening/i);
  assert.equal(out.links[0].path, "/video-scoreboard");
});

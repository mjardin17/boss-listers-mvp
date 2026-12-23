"use strict";
// tests/videoScoreboard.test.js — scoreboard math, honest empty states, and Buddy navigation
const { test } = require("node:test");
const assert = require("node:assert/strict");

const { buildVideoScoreboard, NOT_ENOUGH_TEXT } = require("../lib/videoScoreboard");
const { resolvePage, parseNavigation } = require("../lib/buddy/navigation");

const now = new Date("2026-12-22T19:00:00Z");

const drafts = [
  {
    id: "d-cards-1",
    title: "Pokemon Pikachu Holo",
    channel: { name: "Cards", niche: "cards" },
    format: "short",
    formatLabel: "Short (15-45s)",
    status: "published",
    publishedAt: "2026-12-15T23:00:00Z", // Tuesday 6 PM EST
    createdAt: "2026-12-15T23:00:00Z",
    trackedLink: { code: "v_cards11111", ref: "v_cards11111", shortUrl: "https://boss.example/api/v/v_cards11111" },
    items: [{ id: "i-1", sku: "PKM-1", title: "Pokemon Pikachu Holo", lane: "trading_cards" }],
  },
  {
    id: "d-diecast-1",
    title: "Hot Wheels Camaro",
    channel: { name: "Diecast", niche: "diecast" },
    format: "short",
    formatLabel: "Short (15-45s)",
    status: "published",
    publishedAt: "2026-12-16T15:00:00Z", // Wednesday 10 AM EST
    createdAt: "2026-12-16T15:00:00Z",
    trackedLink: { code: "v_diecast111", ref: "v_diecast111", shortUrl: "https://boss.example/api/v/v_diecast111" },
    items: [{ id: "i-2", sku: "HW-1", title: "Hot Wheels Camaro", lane: "diecast" }],
  },
];

const links = [
  { code: "v_cards11111", draftId: "d-cards-1", clicks: 19 },
];

test("scoreboard reports 'Not enough sales yet' when there are no attributed sales", () => {
  const board = buildVideoScoreboard({ drafts, orders: [], links, now });
  assert.equal(board.totals.totalVideos, 2);
  assert.equal(board.totals.totalSales, 0);
  assert.equal(board.totals.totalRevenue, 0);
  assert.equal(board.highlights.bestChannelThisMonth.label, NOT_ENOUGH_TEXT);
  assert.equal(board.highlights.bestItemType.label, NOT_ENOUGH_TEXT);
  assert.equal(board.highlights.bestDayAndHour.label, NOT_ENOUGH_TEXT);

  const cardsRow = board.videos.find((v) => v.draftId === "d-cards-1");
  const diecastRow = board.videos.find((v) => v.draftId === "d-diecast-1");
  assert.equal(cardsRow.clicks, 19);
  assert.equal(diecastRow.clicks, null);
  assert.equal(cardsRow.confidence, "none");
});

test("scoreboard attributes tracked and inferred sales, calculates revenue and top highlights", () => {
  const orders = [
    {
      id: "ord-1",
      order_status: "paid",
      total_price: 45,
      sold_at: "2026-12-16T01:00:00Z",
      utm_source: "Cards",
      utm_medium: "video",
      utm_campaign: "d-cards-1",
      order_items: [{ sku: "PKM-1", quantity: 1, unit_price: 45 }],
    },
    {
      id: "ord-2",
      order_status: "paid",
      total_price: 55,
      sold_at: "2026-12-16T03:00:00Z",
      raw_data: { ref: "v_cards11111" },
      order_items: [{ sku: "PKM-1", quantity: 1, unit_price: 55 }],
    },
    {
      id: "ord-3",
      order_status: "paid",
      total_price: 12.5,
      sold_at: "2026-12-17T12:00:00Z",
      order_items: [{ sku: "HW-1", quantity: 1, unit_price: 12.5 }],
    },
    // Cancelled order must be ignored
    {
      id: "ord-cancelled",
      order_status: "cancelled",
      total_price: 999,
      sold_at: "2026-12-17T12:00:00Z",
      utm_source: "Diecast",
      utm_medium: "video",
      utm_campaign: "d-diecast-1",
      order_items: [{ sku: "HW-1", quantity: 1, unit_price: 999 }],
    },
  ];

  const board = buildVideoScoreboard({ drafts, orders, links, now, timeZone: "America/New_York" });
  assert.equal(board.totals.totalSales, 3);
  assert.equal(board.totals.trackedSales, 2);
  assert.equal(board.totals.inferredSales, 1);
  assert.equal(board.totals.totalRevenue, 112.5);
  assert.equal(board.totals.totalClicks, 19);

  const cardsRow = board.videos.find((v) => v.draftId === "d-cards-1");
  const diecastRow = board.videos.find((v) => v.draftId === "d-diecast-1");
  assert.equal(cardsRow.salesCount, 2);
  assert.equal(cardsRow.revenue, 100);
  assert.equal(cardsRow.confidence, "tracked");
  assert.equal(diecastRow.salesCount, 1);
  assert.equal(diecastRow.revenue, 12.5);
  assert.equal(diecastRow.confidence, "inferred");

  assert.equal(board.highlights.bestChannelThisMonth.label, "Cards");
  assert.equal(board.highlights.bestChannelThisMonth.revenue, 100);
  assert.equal(board.highlights.bestItemType.label, "Trading cards");
  assert.equal(board.highlights.bestDayAndHour.label, "Tuesday at 6 PM");
});

test("Buddy navigation resolves 'video results' and 'what sold' to /video-scoreboard", () => {
  assert.equal(resolvePage("video results")?.path, "/video-scoreboard");
  assert.equal(resolvePage("what sold")?.path, "/video-scoreboard");
  assert.equal(parseNavigation("open video results")?.page?.path, "/video-scoreboard");
  assert.equal(parseNavigation("go to what sold")?.page?.path, "/video-scoreboard");
  // Ordinary sentence must still NOT navigate
  assert.equal(parseNavigation("what sold today"), null);
});

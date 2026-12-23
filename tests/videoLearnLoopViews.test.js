"use strict";
// tests/videoLearnLoopViews.test.js — learn loop uses views and watch time too
// (rules only; a group needs at least 5 posts before it says anything)
const { test } = require("node:test");
const assert = require("node:assert/strict");

const { buildVideoScoreboard } = require("../lib/videoScoreboard");
const { MIN_GROUP_POSTS, analyzeVideoScoreboard } = require("../lib/videoLearnLoop");

function cardDraft(id, title, publishedAt) {
  return {
    id,
    title,
    channel: { name: "Cards", niche: "cards" },
    format: "short",
    status: "published",
    publishedAt,
    items: [{ id: `i-${id}`, sku: `SKU-${id}`, title, lane: "trading_cards" }],
  };
}

function makeOrder(id, draftId, price, soldAt) {
  return {
    id,
    order_status: "paid",
    total_price: price,
    sold_at: soldAt,
    utm_source: "Cards",
    utm_medium: "video",
    utm_campaign: draftId,
    order_items: [{ sku: "SKU-x", quantity: 1, unit_price: price }],
  };
}

const now = new Date("2026-12-22T12:00:00Z");

test("view rules need at least 5 posts per group", () => {
  assert.equal(MIN_GROUP_POSTS, 5);
});

test("stays quiet on views when a slot has fewer than 5 counted posts", () => {
  const drafts = [
    cardDraft("tue-1", "T1", "2026-12-08T23:00:00Z"), // Tuesday evening
    cardDraft("tue-2", "T2", "2026-12-15T23:00:00Z"),
    cardDraft("tue-3", "T3", "2026-12-01T23:00:00Z"),
    cardDraft("tue-4", "T4", "2026-11-24T23:00:00Z"), // only 4 in the slot
    cardDraft("sat-1", "S1", "2026-12-12T18:00:00Z"), // weekend rest
    cardDraft("sun-1", "S2", "2026-12-13T18:00:00Z"),
  ];
  const stats = [
    { draftId: "tue-1", site: "youtube", views: 1000 },
    { draftId: "tue-2", site: "youtube", views: 1000 },
    { draftId: "tue-3", site: "youtube", views: 1000 },
    { draftId: "tue-4", site: "youtube", views: 1000 },
    { draftId: "sat-1", site: "youtube", views: 250 },
    { draftId: "sun-1", site: "youtube", views: 250 },
  ];
  const board = buildVideoScoreboard({ drafts, orders: [], links: [], stats, now });
  const analysis = analyzeVideoScoreboard(board);
  assert.equal(analysis.suggestions.some((s) => s.kind === "day_time_slot_views"), false);
  assert.equal(analysis.suggestions.some((s) => s.kind === "day_time_slot_views_sales"), false);
});

test("a slot with 5+ counted posts and 2x the views gets a plain views suggestion", () => {
  const drafts = [
    cardDraft("tue-1", "T1", "2026-12-08T23:00:00Z"),
    cardDraft("tue-2", "T2", "2026-12-15T23:00:00Z"),
    cardDraft("tue-3", "T3", "2026-12-01T23:00:00Z"),
    cardDraft("tue-4", "T4", "2026-11-24T23:00:00Z"),
    cardDraft("tue-5", "T5", "2026-11-17T23:00:00Z"), // 5 Tuesday evening posts
    cardDraft("sat-1", "S1", "2026-12-12T18:00:00Z"),
    cardDraft("sun-1", "S2", "2026-12-13T18:00:00Z"),
  ];
  const stats = [
    { draftId: "tue-1", site: "youtube", views: 1000 },
    { draftId: "tue-2", site: "youtube", views: 1000 },
    { draftId: "tue-3", site: "youtube", views: 1000 },
    { draftId: "tue-4", site: "youtube", views: 1000 },
    { draftId: "tue-5", site: "youtube", views: 1000 },
    { draftId: "sat-1", site: "youtube", views: 500 },
    { draftId: "sun-1", site: "youtube", views: 500 },
  ];
  const board = buildVideoScoreboard({ drafts, orders: [], links: [], stats, now });
  const analysis = analyzeVideoScoreboard(board);
  const viewsSuggestion = analysis.suggestions.find((s) => s.kind === "day_time_slot_views");
  assert.ok(viewsSuggestion, "expected a views suggestion");
  assert.match(
    viewsSuggestion.text,
    /Cards shorts posted Tuesday evening gets 2x the views \(5000 views across 5 videos\)\./i
  );
});

test("when the same slot also wins on sales, one sentence says both and the sales-only text is replaced", () => {
  const drafts = [
    cardDraft("tue-1", "T1", "2026-12-08T23:00:00Z"),
    cardDraft("tue-2", "T2", "2026-12-15T23:00:00Z"),
    cardDraft("tue-3", "T3", "2026-12-01T23:00:00Z"),
    cardDraft("tue-4", "T4", "2026-11-24T23:00:00Z"),
    cardDraft("tue-5", "T5", "2026-11-17T23:00:00Z"),
    cardDraft("sat-1", "S1", "2026-12-12T18:00:00Z"),
    cardDraft("sun-1", "S2", "2026-12-13T18:00:00Z"),
  ];
  // 12 sales across the 5 Tuesday videos (avg 2.4), 1 weekend sale across 2
  // videos (avg 0.5) -> 4.8x the sales; views 1000 avg vs 500 avg -> 2x.
  const orders = [
    makeOrder("o1", "tue-1", 20, "2026-12-09T01:00:00Z"),
    makeOrder("o2", "tue-1", 20, "2026-12-09T02:00:00Z"),
    makeOrder("o3", "tue-1", 20, "2026-12-09T03:00:00Z"),
    makeOrder("o4", "tue-1", 20, "2026-12-09T04:00:00Z"),
    makeOrder("o5", "tue-1", 20, "2026-12-09T05:00:00Z"),
    makeOrder("o6", "tue-2", 20, "2026-12-16T01:00:00Z"),
    makeOrder("o7", "tue-2", 20, "2026-12-16T02:00:00Z"),
    makeOrder("o8", "tue-2", 20, "2026-12-16T03:00:00Z"),
    makeOrder("o9", "tue-2", 20, "2026-12-16T04:00:00Z"),
    makeOrder("o10", "tue-2", 20, "2026-12-16T05:00:00Z"),
    makeOrder("o11", "tue-3", 20, "2026-12-02T01:00:00Z"),
    makeOrder("o12", "tue-3", 20, "2026-12-02T02:00:00Z"),
    makeOrder("o13", "sat-1", 20, "2026-12-12T20:00:00Z"),
  ];
  const stats = [
    { draftId: "tue-1", site: "youtube", views: 1000 },
    { draftId: "tue-2", site: "youtube", views: 1000 },
    { draftId: "tue-3", site: "youtube", views: 1000 },
    { draftId: "tue-4", site: "youtube", views: 1000 },
    { draftId: "tue-5", site: "youtube", views: 1000 },
    { draftId: "sat-1", site: "youtube", views: 500 },
    { draftId: "sun-1", site: "youtube", views: 500 },
  ];
  const board = buildVideoScoreboard({ drafts, orders, links: [], stats, now });
  const analysis = analyzeVideoScoreboard(board);
  const combined = analysis.suggestions.find((s) => s.kind === "day_time_slot_views_sales");
  assert.ok(combined, "expected a combined views + sales suggestion");
  assert.match(combined.text, /gets 2x the views and 4\.8x the sales \(5000 views, 12 sales across 5 videos\)\./i);
  assert.equal(
    analysis.suggestions.some((s) => s.id === "slot:Cards:short:2:evening"),
    false,
    "sales-only suggestion for the same slot should be replaced by the combined one"
  );
});

test("watch time rule: a format with 5+ posts holding viewers 1.5x+ longer gets a plain suggestion", () => {
  const drafts = [];
  const stats = [];
  // 5 shorts with short watch time
  for (let i = 1; i <= 5; i++) {
    const id = `short-${i}`;
    drafts.push(cardDraft(id, `Short ${i}`, `2026-12-0${i}T18:00:00Z`));
    stats.push({ draftId: id, site: "youtube", views: 100, watchTimeSeconds: 60 });
  }
  // 5 walkthroughs with long watch time
  for (let i = 1; i <= 5; i++) {
    const id = `walk-${i}`;
    drafts.push({
      id,
      title: `Walkthrough ${i}`,
      channel: { name: "Cards", niche: "cards" },
      format: "walkthrough",
      status: "published",
      publishedAt: `2026-11-2${i}T18:00:00Z`,
      items: [{ id: `i-${id}`, sku: `SKU-${id}`, title: `Walkthrough ${i}`, lane: "trading_cards" }],
    });
    stats.push({ draftId: id, site: "youtube", views: 100, watchTimeSeconds: 180 });
  }
  const board = buildVideoScoreboard({ drafts, orders: [], links: [], stats, now });
  const analysis = analyzeVideoScoreboard(board);
  const watch = analysis.suggestions.find((s) => s.kind === "watch_time");
  assert.ok(watch, "expected a watch-time suggestion");
  assert.match(watch.text, /hold viewers about 3x longer than shorts \(180s average watch time vs 60s\)\./i);
});

test("no stats at all -> no view or watch suggestions (sales rules unchanged)", () => {
  const drafts = [cardDraft("tue-1", "T1", "2026-12-15T23:00:00Z"), cardDraft("sat-1", "S1", "2026-12-12T18:00:00Z")];
  const board = buildVideoScoreboard({ drafts, orders: [], links: [], now });
  const analysis = analyzeVideoScoreboard(board);
  assert.equal(analysis.suggestions.some((s) => s.kind === "day_time_slot_views"), false);
  assert.equal(analysis.suggestions.some((s) => s.kind === "watch_time"), false);
});

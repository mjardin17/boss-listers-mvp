"use strict";
// tests/weeklyMission.test.js — Step 1 tests for lib/weeklyMission.js (fixture data inside tests only)
const { test } = require("node:test");
const assert = require("node:assert/strict");

const {
  MIN_RULE_DATA_POINTS,
  MAX_TASKS,
  NOT_ENOUGH_DATA_TEXT,
  buildWeeklyMission,
} = require("../lib/weeklyMission");

const NOW = new Date("2026-12-23T15:00:00Z");

function makeOrder({ id, sku, title, marketplace = "ebay", price = 15, quantity = 1, daysAgo = 3, utmCampaign = null, utmSource = null }) {
  const soldAt = new Date(NOW.getTime() - daysAgo * 86400000).toISOString();
  return {
    id,
    marketplace,
    order_status: "paid",
    total_price: price * quantity,
    sold_at: soldAt,
    ...(utmCampaign ? { utm_source: utmSource || "Diecast", utm_medium: "video", utm_campaign: utmCampaign } : {}),
    order_items: [{ sku, title, quantity, unit_price: price, subtotal: price * quantity }],
  };
}

function makeVideoDraft({ id, title, channel = "Diecast", niche = "diecast", format = "short", postedAt, itemTitle = "Hot Wheels Skyline", category = "diecast" }) {
  return {
    id,
    title,
    channel: { name: channel, niche },
    format,
    status: "published",
    publishedAt: postedAt,
    items: [{ id: `item-${id}`, sku: `SKU-${id}`, title: itemTitle, category }],
  };
}

test("under 10 data points: says 'not enough data yet' and falls back to safe default mission", () => {
  const sales = [
    makeOrder({ id: "o1", sku: "HW-1", title: "Hot Wheels Civic", price: 12, daysAgo: 2 }),
    makeOrder({ id: "o2", sku: "HW-2", title: "Hot Wheels Supra", price: 14, daysAgo: 5 }),
    makeOrder({ id: "o3", sku: "PKM-1", title: "Pokemon Pikachu Holo", price: 20, daysAgo: 10 }),
  ];
  const products = [
    { sku: "HW-3", title: "Hot Wheels Nissan GT-R", category: "diecast", price: 15, quantity: 2, status: "active", created_at: "2026-12-01T12:00:00Z" },
  ];
  const videoDrafts = [
    makeVideoDraft({ id: "v1", title: "Pick Your Car Ep 1", postedAt: "2026-12-18T23:00:00Z" }),
  ];
  const shelflineStats = [
    { draftId: "v1", site: "youtube", channel: "Diecast", views: 420, likes: 18, comments: 3, watchTimeSeconds: 200 },
  ];

  const mission = buildWeeklyMission({
    sales,
    products,
    videoDrafts,
    shelflineStats,
    shelflineConfigured: true,
    now: NOW,
  });

  assert.equal(MIN_RULE_DATA_POINTS, 10);
  assert.equal(mission.weekStart, "2026-12-21");
  assert.equal(mission.draftOnly, true);
  assert.equal(mission.allFallback, true);
  assert.equal(mission.fallbackUsed, true);
  assert.ok(mission.tasks.length >= 1 && mission.tasks.length <= MAX_TASKS);

  for (const task of mission.tasks) {
    assert.equal(task.enoughData, false);
    assert.equal(task.fallback, true);
    assert.ok(task.sampleSize < 10);
    assert.ok(task.justification.toLowerCase().includes(NOT_ENOUGH_DATA_TEXT), `Expected not enough data yet in: ${task.justification}`);
    assert.ok(task.realNumber && typeof task.realNumber.value === "number");
  }

  // Safe default references what actually sold (Diecast) and what got the most views (420 views)
  assert.match(mission.tasks[0].title, /die-cast cars/i);
  assert.match(mission.tasks[1].justification, /420 views/i);
});

test("with >= 10 real data points: applies plain rules using 7d/28d sales, stock levels/ages, videos, and Shelfline numbers", () => {
  const sales = [];
  // 12 Diecast sales over 28d (6 in last 7d) on eBay + 2 Trading cards on Whatnot
  for (let i = 1; i <= 12; i += 1) {
    sales.push(
      makeOrder({
        id: `d-${i}`,
        sku: `HW-${i}`,
        title: `Hot Wheels Car #${i}`,
        marketplace: "ebay",
        price: 15,
        daysAgo: i <= 6 ? i : i + 5,
        utmCampaign: i <= 4 ? `vid-${i}` : null,
      })
    );
  }
  sales.push(makeOrder({ id: "c-1", sku: "PKM-1", title: "Pokemon Umbreon", marketplace: "whatnot", price: 40, daysAgo: 4 }));
  sales.push(makeOrder({ id: "c-2", sku: "PKM-2", title: "Pokemon Lugia", marketplace: "whatnot", price: 50, daysAgo: 12 }));

  const products = [
    { sku: "HW-A", title: "Hot Wheels Porsche 911", category: "diecast", price: 18, quantity: 2, status: "active", created_at: "2026-12-10T12:00:00Z" },
    { sku: "HW-B", title: "Hot Wheels Camaro", category: "diecast", price: 12, quantity: 1, status: "active", created_at: "2026-11-01T12:00:00Z" },
    { sku: "PKM-A", title: "Pokemon Mewtwo", category: "trading_cards", price: 25, quantity: 5, status: "active", created_at: "2026-10-01T12:00:00Z" },
  ];

  // 11 videos posted in last 28d: Friday 6 PM EST (23:00Z) Diecast videos clearly win
  const videoDrafts = [];
  const shelflineStats = [];
  const videoLinks = [];
  const fridayDates = [
    "2026-12-04T23:00:00Z",
    "2026-12-11T23:00:00Z",
    "2026-12-18T23:00:00Z",
    "2026-12-18T23:15:00Z",
    "2026-12-11T23:20:00Z",
    "2026-12-04T23:30:00Z",
  ];
  fridayDates.forEach((postedAt, idx) => {
    const id = `vid-${idx + 1}`;
    videoDrafts.push(makeVideoDraft({ id, title: `Pick Your Car #${idx + 1}`, channel: "Diecast", niche: "diecast", postedAt }));
    shelflineStats.push({ draftId: id, site: "youtube", channel: "Diecast", views: 2000 + idx * 100, likes: 80, comments: 12, watchTimeSeconds: 900 });
    videoLinks.push({ draftId: id, code: `lnk${idx + 1}`, clicks: 35 });
  });
  for (let i = 0; i < 5; i += 1) {
    const id = `card-vid-${i + 1}`;
    videoDrafts.push(
      makeVideoDraft({
        id,
        title: `Card Pull #${i + 1}`,
        channel: "Cards",
        niche: "cards",
        postedAt: `2026-12-${String(6 + i * 2).padStart(2, "0")}T16:00:00Z`,
        itemTitle: "Pokemon Trainer Card",
        category: "trading_cards",
      })
    );
    shelflineStats.push({ draftId: id, site: "youtube", channel: "Cards", views: 300, likes: 10, comments: 1, watchTimeSeconds: 120 });
    videoLinks.push({ draftId: id, code: `clnk${i + 1}`, clicks: 5 });
  }

  const shelflineChannels = [
    { id: "ch-1", name: "Diecast", niche: "diecast", connected: true, uploadsLeft: 5 },
    { id: "ch-2", name: "Cards", niche: "cards", connected: true, uploadsLeft: 6 },
  ];

  const mission = buildWeeklyMission({
    sales,
    products,
    videoDrafts,
    videoLinks,
    shelflineStats,
    shelflineChannels,
    shelflineConfigured: true,
    now: NOW,
    timeZone: "America/New_York",
  });

  assert.equal(mission.allFallback, false);
  assert.equal(mission.fallbackUsed, false);
  assert.equal(mission.tasks.length, 3);

  // Task 1: List more die-cast cars on eBay
  const listTask = mission.tasks[0];
  assert.equal(listTask.kind, "list_stock");
  assert.equal(listTask.enoughData, true);
  assert.equal(listTask.sampleSize, 14);
  assert.match(listTask.title, /List \d+ more die-cast cars on eBay/i);
  assert.match(listTask.justification, /12 Diecast sold in the last 28 days/i);

  // Task 2: Make 3 Pick Your Car videos
  const videoTask = mission.tasks[1];
  assert.equal(videoTask.kind, "make_videos");
  assert.equal(videoTask.enoughData, true);
  assert.equal(videoTask.sampleSize, 11);
  assert.match(videoTask.title, /Make 3 Pick Your Car videos/i);
  assert.equal(videoTask.realNumber.trackedSales, 4);

  // Task 3: Post Friday 6 PM to the Diecast channel
  const postTask = mission.tasks[2];
  assert.equal(postTask.kind, "schedule_video_slot");
  assert.equal(postTask.enoughData, true);
  assert.equal(postTask.sampleSize, 11);
  assert.match(postTask.title, /Post Friday 6 PM to the Diecast channel/i);
  assert.match(postTask.justification, /Shelfline shows 2 connected channels/i);

  // Metrics verify both 7d and 28d windows + Shelfline
  assert.equal(mission.metrics.sales7d.itemCount, 7);
  assert.equal(mission.metrics.sales28d.itemCount, 14);
  assert.equal(mission.metrics.stock.listedUnits, 8);
  assert.equal(mission.metrics.stock.staleListedItems, 2);
  assert.equal(mission.metrics.shelfline.configured, true);
  assert.equal(mission.metrics.shelfline.connectedChannels, 2);
  assert.equal(mission.metrics.shelfline.uploadsLeftTotal, 11);
});

test("never includes Base Set 2 Charizard 4/130 in sales, stock, or video mission output", () => {
  const sales = Array.from({ length: 12 }, (_, i) =>
    makeOrder({
      id: `cz-${i}`,
      sku: `BS2-4-${i}`,
      title: "Pokemon Base Set 2 Charizard 4/130 Holo",
      price: 350,
      daysAgo: 2,
    })
  );
  const products = [
    { sku: "BS2-4", title: "Pokemon Base Set 2 Charizard 4/130", category: "trading_cards", price: 400, quantity: 1, status: "active" },
  ];
  const videoDrafts = [
    makeVideoDraft({
      id: "v-cz",
      title: "Base Set 2 Charizard 4/130 Showcase",
      channel: "Cards",
      niche: "cards",
      postedAt: "2026-12-20T23:00:00Z",
      itemTitle: "Base Set 2 Charizard 4/130",
      category: "trading_cards",
    }),
  ];

  const mission = buildWeeklyMission({ sales, products, videoDrafts, now: NOW });
  assert.equal(mission.metrics.sales28d.itemCount, 0);
  assert.equal(mission.metrics.stock.totalItems, 0);
  assert.equal(mission.allFallback, true);
  assert.doesNotMatch(JSON.stringify(mission), /charizard/i);
});

test("zero real data never invents numbers and returns clean safe defaults", () => {
  const mission = buildWeeklyMission({ now: NOW });
  assert.equal(mission.allFallback, true);
  assert.equal(mission.metrics.sales7d.itemCount, 0);
  assert.equal(mission.metrics.sales28d.itemCount, 0);
  assert.equal(mission.metrics.video28d.views, null);
  assert.equal(mission.metrics.video28d.clicks, null);
  assert.equal(mission.metrics.shelfline.configured, false);
  assert.equal(mission.metrics.shelfline.totalViews, null);
  assert.ok(mission.tasks.length <= MAX_TASKS);
  for (const task of mission.tasks) {
    assert.equal(task.sampleSize, 0);
    assert.match(task.justification, /not enough data yet/i);
  }
});

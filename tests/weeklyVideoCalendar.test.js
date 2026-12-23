"use strict";
// tests/weeklyVideoCalendar.test.js — weekly calendar planner, learn-loop day placement, and draft-only queue integration
const { test } = require("node:test");
const assert = require("node:assert/strict");
const os = require("node:os");
const path = require("node:path");
const fs = require("node:fs");

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bl-video-calendar-"));
process.env.DATA_DIR = tmpDir;
process.env.APP_URL = "https://boss.example";

delete require.cache[require.resolve("../lib/weeklyVideoCalendar")];
delete require.cache[require.resolve("../lib/videoDraft")];
delete require.cache[require.resolve("../lib/videoTracking")];

const {
  planWeeklyCalendar,
  buildWeeklyCalendarDrafts,
  getSavedWeeklyCalendar,
  getMondayWeekStart,
  isProtectedCharizard,
} = require("../lib/weeklyVideoCalendar");
const { listDrafts } = require("../lib/videoDraft");
const { resolvePage } = require("../lib/buddy/navigation");

const fakeFetch = async () =>
  new Response(JSON.stringify({ ok: true }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });

const channels = [
  { id: "ch-cards", name: "Cards", niche: "cards", group: "Cards", status: "connected" },
  { id: "ch-diecast", name: "Diecast", niche: "diecast", group: "Diecast", status: "not_connected" },
];

const categoryMapping = {
  trading_cards: "Cards",
  pokemon: "Cards",
  hot_wheels: "Diecast",
  diecast: "Diecast",
};

const sampleProducts = [
  {
    id: "p-1",
    sku: "PKM-LUGIA",
    title: "Pokemon Lugia Neo Genesis Holo",
    category: "trading_cards",
    price: 220,
    quantity: 1,
    status: "active",
    featured: true,
    created_at: "2026-12-20T12:00:00Z",
    store_url: "https://store.example/p/pkm-lugia",
  },
  {
    id: "p-2",
    sku: "HW-SKYLINE",
    title: "Hot Wheels Nissan Skyline GT-R",
    category: "diecast",
    price: 14,
    compare_at_price: 22,
    on_sale: true,
    quantity: 3,
    status: "active",
    created_at: "2026-10-01T12:00:00Z",
    store_url: "https://store.example/p/hw-skyline",
  },
  {
    id: "p-3",
    sku: "PKM-OLD",
    title: "Pokemon Mewtwo Promo Card",
    category: "trading_cards",
    price: 35,
    quantity: 2,
    status: "active",
    created_at: "2026-08-15T12:00:00Z",
    store_url: "https://store.example/p/pkm-old",
  },
  {
    id: "p-4",
    sku: "PKM-SOLDOUT",
    title: "Pokemon Umbreon VMAX",
    category: "trading_cards",
    price: 80,
    quantity: 0,
    status: "out_of_stock",
    updated_at: "2026-12-21T12:00:00Z",
  },
  // Protected Charizard must ALWAYS be skipped
  {
    id: "p-charizard",
    sku: "PKM-BS2-4",
    title: "Pokemon Base Set 2 Charizard 4/130 Holo",
    category: "trading_cards",
    price: 999,
    quantity: 1,
    status: "active",
    featured: true,
    created_at: "2026-12-21T12:00:00Z",
  },
];

test("planWeeklyCalendar covers all 5 real stock buckets, skips protected Charizard, and respects learn loop best days", () => {
  assert.equal(isProtectedCharizard(sampleProducts[4]), true);
  assert.equal(getMondayWeekStart(new Date("2026-12-23T15:00:00Z")), "2026-12-21");

  const learnLoop = {
    enoughData: true,
    bestDaysOverall: [{ dayIndex: 3, dayName: "Wednesday", salesCount: 8 }],
    bestDaysByChannel: {
      Cards: [{ dayIndex: 4, dayName: "Thursday", salesCount: 9 }],
      Diecast: [{ dayIndex: 5, dayName: "Friday", salesCount: 6 }],
    },
  };

  const plan = planWeeklyCalendar({
    products: sampleProducts,
    orders: [],
    channels,
    categoryMapping,
    learnLoop,
    weekStart: "2026-12-21",
  });

  const buckets = new Set(plan.slots.map((s) => s.bucket));
  assert.ok(buckets.has("best_of"));
  assert.ok(buckets.has("new_arrivals"));
  assert.ok(buckets.has("price_drops"));
  assert.ok(buckets.has("sold_out_recaps"));
  assert.ok(buckets.has("sitting_longest"));

  // Never includes protected Charizard
  for (const slot of plan.slots) {
    for (const it of slot.items) {
      assert.doesNotMatch(it.title, /Base Set 2 Charizard/i);
    }
  }

  // Respects learn loop's best days: Best of Cards -> Thursday, Best of Diecast -> Friday
  const bestCards = plan.slots.find((s) => s.bucket === "best_of" && s.channel.name === "Cards");
  const bestDiecast = plan.slots.find((s) => s.bucket === "best_of" && s.channel.name === "Diecast");
  assert.equal(bestCards.dayName, "Thursday");
  assert.equal(bestDiecast.dayName, "Friday");
  assert.equal(plan.usedLearnLoopDays, true);
});

test("buildWeeklyCalendarDrafts lands drafts in videoDraft queue as draft-only and avoids duplicates on re-run", async () => {
  const first = await buildWeeklyCalendarDrafts({
    tenantId: "tenant-cal-1",
    ownerUserId: "user-1",
    products: sampleProducts,
    orders: [],
    channels,
    categoryMapping,
    weekStart: "2026-12-21",
    fetchImpl: fakeFetch,
  });

  assert.ok(first.createdDrafts.length >= 5);
  assert.equal(first.skippedExisting, 0);
  assert.equal(first.calendar.draftOnly, true);
  assert.ok(first.createdDrafts.every((d) => d.status === "drafting"));
  assert.ok(first.createdDrafts.every((d) => d.calendarWeekStart === "2026-12-21"));

  const queued = await listDrafts("tenant-cal-1", 100);
  assert.equal(queued.length, first.createdDrafts.length);

  // Second run for same week must be idempotent (no duplicate drafts)
  const second = await buildWeeklyCalendarDrafts({
    tenantId: "tenant-cal-1",
    ownerUserId: "user-1",
    products: sampleProducts,
    orders: [],
    channels,
    categoryMapping,
    weekStart: "2026-12-21",
    fetchImpl: fakeFetch,
  });
  assert.equal(second.createdDrafts.length, 0);
  assert.equal(second.skippedExisting, first.createdDrafts.length);

  const saved = await getSavedWeeklyCalendar("tenant-cal-1", "2026-12-21");
  assert.ok(saved);
  assert.equal(saved.slots.length, first.calendar.slots.length);
  assert.ok(saved.slots.every((s) => s.status === "drafting" && s.draftId));
});

test("Buddy navigation resolves weekly calendar aliases", () => {
  assert.equal(resolvePage("weekly calendar")?.path, "/video-calendar");
  assert.equal(resolvePage("video calendar")?.path, "/video-calendar");
});

test("cleanup temp dir", () => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

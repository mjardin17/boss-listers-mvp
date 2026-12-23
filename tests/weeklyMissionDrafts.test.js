"use strict";
// tests/weeklyMissionDrafts.test.js — Step 3 tests: approved mission tasks become drafts ONLY
// (listing drafts in Lounge, video drafts in /video-drafts with scheduled slots; nothing publishes).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bl-mission-drafts-"));
process.env.DATA_DIR = tmpDir;
process.env.INTAKE_FILE = path.join(tmpDir, "intake-items.json");
process.env.APP_URL = "https://boss.example";

delete require.cache[require.resolve("../lib/weeklyMissionDrafts")];
delete require.cache[require.resolve("../lib/weeklyMissionStore")];
delete require.cache[require.resolve("../lib/videoDraft")];
delete require.cache[require.resolve("../lib/videoTracking")];

const { buildWeeklyMission } = require("../lib/weeklyMission");
const { approveMission } = require("../lib/weeklyMissionStore");
const { createDraftsForMission, getIntakeFilePath } = require("../lib/weeklyMissionDrafts");
const { listDrafts } = require("../lib/videoDraft");

const NOW = new Date("2026-12-23T15:00:00Z");

const fakeFetch = async () =>
  new Response(JSON.stringify({ ok: true, id: "ord-draft-test" }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });

const channels = [
  { id: "ch-diecast", name: "Diecast", niche: "diecast", group: "Diecast", status: "connected" },
  { id: "ch-cards", name: "Cards", niche: "cards", group: "Cards", status: "not_connected" },
];

const products = [
  {
    sku: "HW-UNLISTED-1",
    title: "Hot Wheels Civic Type R",
    category: "diecast",
    price: 16,
    quantity: 1,
    condition: "New",
    status: "draft",
    published: false,
    image_url: "https://images.example/civic.jpg",
  },
  {
    sku: "HW-LIVE-1",
    title: "Hot Wheels Nissan Skyline GT-R",
    category: "diecast",
    price: 22,
    quantity: 2,
    condition: "New",
    status: "active",
    published: true,
    created_at: "2026-12-10T12:00:00Z",
    image_url: "https://images.example/skyline.jpg",
  },
  // Protected Charizard must NEVER enter any Lounge or video draft
  {
    sku: "PKM-BS2-4",
    title: "Pokemon Base Set 2 Charizard 4/130 Holo",
    category: "trading_cards",
    price: 450,
    quantity: 1,
    status: "draft",
    published: false,
  },
];

test("approved mission creates Lounge listing drafts and scheduled /video-drafts drafts only (never publishes)", async () => {
  const sales = Array.from({ length: 12 }, (_, i) => ({
    id: `ord-${i}`,
    marketplace: "ebay",
    order_status: "paid",
    total_price: 15,
    sold_at: new Date(NOW.getTime() - (i + 1) * 86400000).toISOString(),
    order_items: [{ sku: `HW-S-${i}`, title: `Hot Wheels Car ${i}`, quantity: 1, unit_price: 15 }],
  }));

  const mission = buildWeeklyMission({ sales, products, channels, now: NOW });

  const approved = await approveMission({
    tenantId: "tenant-drafts-1",
    mission,
    env: {
      EMPIRE_OPERATOR_TOKEN: "fixture-token",
      EMPIRE_COMMAND_CENTER_URL: "http://127.0.0.1:3997",
    },
    fetchImpl: fakeFetch,
    now: NOW,
    onApprovedDrafts: ({ mission: m }) =>
      createDraftsForMission({
        mission: m,
        tenantId: "tenant-drafts-1",
        ownerUserId: "user-1",
        products,
        channels,
        fetchImpl: fakeFetch,
        now: NOW,
      }),
  });

  assert.equal(approved.ok, true);
  const drafts = approved.record.drafts;
  assert.equal(drafts.draftOnly, true);
  assert.equal(drafts.publishedCount, 0);
  assert.ok(drafts.loungeDrafts.length >= 1, "expected Lounge listing drafts");
  assert.ok(drafts.videoDrafts.length >= 2, "expected scheduled video drafts");

  // Verify Lounge intake store received private drafts (stage: draft, status: needs_ok)
  const loungeItems = JSON.parse(fs.readFileSync(getIntakeFilePath(), "utf8")).filter((i) => i.tenantId === "tenant-drafts-1");
  assert.equal(loungeItems.length, drafts.loungeDrafts.length);
  assert.ok(loungeItems.every((i) => i.stage === "draft" && i.status === "needs_ok"));
  assert.equal(loungeItems[0].sku, "HW-UNLISTED-1");
  assert.deepEqual(loungeItems[0].photos, ["https://images.example/civic.jpg"]);

  // Verify /video-drafts queue received draft-only scheduled slots
  const queuedVideos = await listDrafts("tenant-drafts-1", 100);
  assert.equal(queuedVideos.length, drafts.videoDrafts.length);
  for (const vd of queuedVideos) {
    assert.equal(vd.status, "drafting");
    assert.equal(vd.publishedAt, null);
    assert.ok(vd.scheduledFor, "every mission video draft must have a scheduled slot");
    assert.equal(vd.calendarWeekStart, mission.weekStart);
  }

  // Protected Charizard must never appear in any created draft
  assert.doesNotMatch(JSON.stringify(loungeItems), /charizard/i);
  assert.doesNotMatch(JSON.stringify(queuedVideos), /charizard/i);

  // Idempotency: running again for the same mission creates zero duplicate drafts
  const second = await createDraftsForMission({
    mission,
    tenantId: "tenant-drafts-1",
    ownerUserId: "user-1",
    products,
    channels,
    fetchImpl: fakeFetch,
    now: NOW,
  });
  assert.equal(second.reusedExisting, drafts.loungeDrafts.length + drafts.videoDrafts.length);
  assert.equal((await listDrafts("tenant-drafts-1", 100)).length, queuedVideos.length);
  assert.equal(JSON.parse(fs.readFileSync(getIntakeFilePath(), "utf8")).filter((i) => i.tenantId === "tenant-drafts-1").length, loungeItems.length);
});

test("cleanup temp dir", () => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

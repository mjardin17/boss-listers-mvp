"use strict";
// tests/channelVideos.test.js — channel registry tests (real module, no HTTP)
const { test } = require("node:test");
const assert = require("node:assert/strict");
const os = require("node:os");
const path = require("node:path");
const fs = require("node:fs");

// Isolate DATA_DIR per test file run.
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bl-channel-videos-"));
process.env.DATA_DIR = tmpDir;

// Clear module cache so fresh state is loaded.
delete require.cache[require.resolve("../lib/channelVideos")];
const {
  listChannels,
  saveChannel,
  deleteChannel,
  updateChannelConnection,
  getCategoryMapping,
  saveCategoryMapping,
  channelGroupForCategory,
  DEFAULT_CHANNELS,
  DEFAULT_CATEGORY_MAPPING,
} = require("../lib/channelVideos");

test("default channels seed with Cards and Diecast, both not_connected", async () => {
  const channels = await listChannels();
  assert.equal(channels.length, 2);
  const names = channels.map((c) => c.name);
  assert.ok(names.includes("Cards"));
  assert.ok(names.includes("Diecast"));
  for (const c of channels) {
    assert.equal(c.status, "not_connected");
    assert.equal(c.youtubeChannelId, null);
  }
});

test("default category mapping: cards -> Cards, diecast -> Diecast, other -> null", async () => {
  const mapping = await getCategoryMapping();
  assert.equal(mapping["trading_cards"], "Cards");
  assert.equal(mapping["pokemon"], "Cards");
  assert.equal(mapping["sports_cards"], "Cards");
  assert.equal(mapping["hot_wheels"], "Diecast");
  assert.equal(mapping["diecast"], "Diecast");
  assert.equal(mapping["comics"], undefined);
});

test("channelGroupForCategory returns mapped group or null", async () => {
  assert.equal(await channelGroupForCategory("pokemon"), "Cards");
  assert.equal(await channelGroupForCategory("hot_wheels"), "Diecast");
  assert.equal(await channelGroupForCategory("comics"), null);
});

test("saveChannel persists and listChannels reflects it", async () => {
  const saved = await saveChannel({
    id: "test-ch-1",
    name: "Test Channel",
    niche: "cards",
    styleNotes: "Test notes",
    defaultTags: ["#test"],
    defaultDescriptionFooter: "Test footer",
    youtubeChannelId: null,
    status: "not_connected",
    group: "Cards",
  });
  assert.equal(saved.name, "Test Channel");
  const channels = await listChannels();
  const found = channels.find((c) => c.id === "test-ch-1");
  assert.ok(found);
  assert.equal(found.name, "Test Channel");
});

test("updateChannelConnection sets youtubeChannelId and status", async () => {
  const updated = await updateChannelConnection("test-ch-1", "UC123456789", "connected");
  assert.equal(updated.youtubeChannelId, "UC123456789");
  assert.equal(updated.status, "connected");
  const channels = await listChannels();
  const found = channels.find((c) => c.id === "test-ch-1");
  assert.equal(found.youtubeChannelId, "UC123456789");
  assert.equal(found.status, "connected");
});

test("saveCategoryMapping persists and channelGroupForCategory reflects it", async () => {
  await saveCategoryMapping({ comics: "Main" });
  assert.equal(await channelGroupForCategory("comics"), "Main");
  const mapping = await getCategoryMapping();
  assert.equal(mapping["comics"], "Main");
});

test("deleteChannel removes the channel", async () => {
  await deleteChannel("test-ch-1");
  const channels = await listChannels();
  assert.ok(!channels.find((c) => c.id === "test-ch-1"));
});

// Cleanup.
test("cleanup temp dir", () => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

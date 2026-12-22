"use strict";
// tests/videoDraft.test.js — video draft builder tests (real module, HTTP faked)
const { test } = require("node:test");
const assert = require("node:assert/strict");
const os = require("node:os");
const path = require("node:path");
const fs = require("node:fs");

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bl-video-draft-"));
process.env.DATA_DIR = tmpDir;

delete require.cache[require.resolve("../lib/videoDraft")];
const { createDraft, getDraft, listDrafts, FORMATS, buildScript } = require("../lib/videoDraft");

const fakeFetch = async (url, opts) => {
  return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
};

const items = [
  {
    id: "item-1",
    title: "Pokemon Charizard Base Set 4/130",
    set: "Base Set",
    cardNumber: "4/130",
    variant: "1st Edition",
    condition: "Near Mint",
    priceMedian: 145.00,
    priceSource: "eBay sold",
    lane: "trading_cards",
    category: "trading_cards",
    imageUrl: "https://store.example/item/1/photo.jpg",
    storeUrl: "https://store.example/item/1",
    description: "A Pokemon card.",
  },
  {
    id: "item-2",
    title: "Hot Wheels '67 Camaro",
    set: null,
    cardNumber: null,
    variant: "Redline",
    condition: "Mint",
    priceMedian: 8.50,
    priceSource: "eBay sold",
    lane: "diecast",
    category: "diecast",
    imageUrl: "https://store.example/item/2/photo.jpg",
    storeUrl: "https://store.example/item/2",
    description: "A Hot Wheels car.",
  },
];

const channel = { id: "ch-1", name: "Cards", niche: "cards", group: "Cards", status: "not_connected" };

test("FORMATS has short and walkthrough", () => {
  assert.ok(FORMATS.short);
  assert.ok(FORMATS.walkthrough);
  assert.equal(FORMATS.short.site, "shorts");
  assert.equal(FORMATS.walkthrough.site, "youtube");
});

test("createDraft builds draft from real item data", async () => {
  const draft = await createDraft({ items, channel, format: "short", tenantId: "tenant-1", ownerUserId: "user-1", fetchImpl: fakeFetch });
  assert.equal(draft.status, "drafting");
  assert.equal(draft.title.length <= 100, true);
  assert.equal(draft.titleLength, draft.title.length);
  assert.equal(draft.titleMax, 100);
  assert.equal(draft.format, "short");
  assert.equal(draft.channel.name, "Cards");
  assert.equal(draft.items.length, 2);
  assert.ok(draft.description.includes("Pokemon Charizard Base Set 4/130"));
  assert.ok(draft.description.includes("recent sold around $145.00"));
  assert.ok(draft.tags.includes("#BossListers"));
  assert.ok(draft.tags.includes("#ProductSpotlight"));
  assert.equal(draft.videoFilePath, path.join(tmpDir, "videoDrafts", `${draft.id}.mp4`));
  assert.ok(draft.createdAt);
  assert.ok(draft.updatedAt);
});

test("title is truncated at 100 characters with ellipsis", async () => {
  const longItem = { ...items[0], title: "A".repeat(120) };
  const draft = await createDraft({ items: [longItem], channel, format: "short", tenantId: "tenant-1", ownerUserId: "user-1", fetchImpl: fakeFetch });
  assert.ok(draft.title.length <= 100);
  assert.ok(draft.title.endsWith("…"));
});

test("getDraft returns the created draft", async () => {
  const draft = await createDraft({ items: [items[0]], channel, format: "short", tenantId: "tenant-1", ownerUserId: "user-1", fetchImpl: fakeFetch });
  const fetched = await getDraft(draft.id);
  assert.ok(fetched);
  assert.equal(fetched.id, draft.id);
  assert.equal(fetched.title, draft.title);
});

test("listDrafts returns drafts for the tenant", async () => {
  const draft = await createDraft({ items: [items[0]], channel, format: "short", tenantId: "tenant-list-1", ownerUserId: "user-1", fetchImpl: fakeFetch });
  await createDraft({ items: [items[1]], channel, format: "short", tenantId: "tenant-list-2", ownerUserId: "user-1", fetchImpl: fakeFetch });
  const drafts = await listDrafts("tenant-list-1");
  assert.ok(drafts.length >= 1);
  assert.ok(drafts.some((d) => d.id === draft.id));
  assert.ok(drafts.every((d) => d.tenantId === "tenant-list-1"));
});

test("buildScript returns script and topic from real item data", async () => {
  const result = await buildScript(items[0], channel, FORMATS.short, fakeFetch);
  assert.ok(result.topic);
  assert.ok(result.topic.includes("Base Set #4/130"));
  assert.ok(result.topic.includes("Near Mint"));
  assert.ok(result.topic.includes("$145.00"));
  assert.ok(result.script);
  assert.ok(Array.isArray(result.script.scenes));
});

// Cleanup.
test("cleanup temp dir", () => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

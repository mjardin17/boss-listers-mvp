"use strict";
// scripts/test-youtube-channels.js
// Tests for the per-channel YouTube slots and the video-draft channel picker
// (lib/youtubeChannels.js). Real data only: fixtures are generic test items
// and channel metadata — never a real listing, never tokens.

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "bl-yt-channels-"));

const test = require("node:test");
const assert = require("node:assert/strict");

const {
  normalizeYouTubeChannel,
  normalizeYouTubeChannels,
  mergeChannelOptions,
  channelGroupForCategory,
  defaultChannelForCategory,
  defaultChannelForItems,
  resolveDraftChannel,
  validateChannelPick,
  buildDraftChannelUpdate,
} = require("../lib/youtubeChannels");

const CARDS = {
  channelId: "UC-cards-test",
  channelTitle: "Cards",
  channelThumbnailUrl: "https://example.test/cards.jpg",
  channelSubscriberCount: "1200",
  status: "connected",
};
const DIECAST = {
  channelId: "UC-diecast-test",
  channelTitle: "Diecast",
  channelThumbnailUrl: "https://example.test/diecast.jpg",
  channelSubscriberCount: "340",
  status: "connected",
};
const RETRO = {
  channelId: "UC-retro-test",
  channelTitle: "Retro Toys",
  channelThumbnailUrl: null,
  channelSubscriberCount: null,
  status: "connected",
};
const CHANNELS = [CARDS, DIECAST, RETRO];
const MAPPING = {
  trading_cards: "Cards",
  pokemon: "Cards",
  sports_cards: "Cards",
  other_cards: "Cards",
  hot_wheels: "Diecast",
  diecast: "Diecast",
  diecast_cars: "Diecast",
};

test("channel slots normalize to safe metadata and never carry tokens", () => {
  const channel = normalizeYouTubeChannel({
    ...CARDS,
    accessToken: "secret-access",
    refreshToken: "secret-refresh",
    encrypted_credentials: "secret-cipher",
  });
  assert.equal(channel.channelId, "UC-cards-test");
  assert.equal(channel.channelTitle, "Cards");
  assert.equal(channel.accessToken, undefined);
  assert.equal(channel.refreshToken, undefined);
  assert.equal(channel.encrypted_credentials, undefined);
  assert.equal(JSON.stringify(channel).includes("secret"), false);
});

test("channel slots dedupe by channel id and sort by title", () => {
  const list = normalizeYouTubeChannels([DIECAST, CARDS, { ...CARDS }, RETRO, null, { channelId: "", channelTitle: "" }]);
  assert.deepEqual(list.map((c) => c.channelTitle), ["Cards", "Diecast", "Retro Toys"]);
  assert.equal(list.length, 3);
});

test("picker options merge connected YouTube channels with registry channels Josh adds", () => {
  const options = mergeChannelOptions({
    youtubeChannels: [CARDS, DIECAST],
    registryChannels: [
      { id: "reg-cards", name: "Cards", youtubeChannelId: "UC-cards-test" },
      { id: "reg-retro", name: "Retro Toys", youtubeChannelId: "UC-retro-test" },
      { id: "reg-main", name: "Main", youtubeChannelId: null },
    ],
  });
  assert.deepEqual(options.map((c) => c.channelTitle), ["Cards", "Diecast", "Main", "Retro Toys"]);
  assert.equal(options.find((c) => c.channelTitle === "Cards").source, "youtube");
  assert.equal(options.find((c) => c.channelTitle === "Main").source, "registry");
});

test("default channel is picked from the item category (cards -> Cards, diecast -> Diecast)", () => {
  assert.equal(defaultChannelForCategory("trading_cards", CHANNELS, MAPPING).channelTitle, "Cards");
  assert.equal(defaultChannelForCategory("hot_wheels", CHANNELS, MAPPING).channelTitle, "Diecast");
  assert.equal(
    defaultChannelForItems([{ title: "1999 trading card, near mint", category: "trading_cards" }], CHANNELS, MAPPING)
      .channelTitle,
    "Cards",
  );
  assert.equal(
    defaultChannelForItems([{ title: "1:64 diecast car, loose", category: "diecast" }], CHANNELS, MAPPING).channelTitle,
    "Diecast",
  );
});

test("unknown categories get no default — Josh picks, nothing is guessed", () => {
  assert.equal(defaultChannelForCategory("kitchen", CHANNELS, MAPPING), null);
  assert.equal(defaultChannelForItems([{ title: "Wooden spoon", category: "kitchen" }], CHANNELS, MAPPING), null);
  assert.equal(defaultChannelForItems([], CHANNELS, MAPPING), null);
});

test("the category mapping is editable: a channel Josh adds can become the default", () => {
  const edited = { ...MAPPING, figures: "Retro Toys" };
  assert.equal(channelGroupForCategory("figures", edited), "Retro Toys");
  assert.equal(defaultChannelForCategory("figures", CHANNELS, edited).channelTitle, "Retro Toys");
  // Without the edit, figures has no default.
  assert.equal(defaultChannelForCategory("figures", CHANNELS, MAPPING), null);
});

test("a manual pick is stored with the draft and always wins over the category default", () => {
  const draft = {
    id: "draft-test-1",
    title: "Trading card video",
    items: [{ title: "1999 trading card, near mint", category: "trading_cards" }],
    channel: { name: "Cards" },
  };
  // Default first: cards -> Cards.
  const before = resolveDraftChannel({ draft, channels: CHANNELS, mapping: MAPPING });
  assert.equal(before.channel.channelTitle, "Cards");
  assert.equal(before.source, "category-default");

  // Josh changes the pick to Diecast; it is stored with the draft.
  const update = buildDraftChannelUpdate(draft, DIECAST, { source: "manual" });
  assert.equal(update.youtubeChannelId, "UC-diecast-test");
  assert.equal(update.youtubeChannelTitle, "Diecast");
  assert.equal(update.youtubeChannelSource, "manual");
  assert.ok(update.youtubeChannelUpdatedAt);

  const after = resolveDraftChannel({ draft: { ...draft, ...update }, channels: CHANNELS, mapping: MAPPING });
  assert.equal(after.channel.channelTitle, "Diecast");
  assert.equal(after.source, "manual");
});

test("an unconnected channel pick is rejected with plain words", () => {
  const bad = validateChannelPick("UC-not-connected", CHANNELS);
  assert.equal(bad.ok, false);
  assert.match(bad.error, /not connected/i);
  const empty = validateChannelPick("", CHANNELS);
  assert.equal(empty.ok, false);
  const good = validateChannelPick("UC-cards-test", CHANNELS);
  assert.equal(good.ok, true);
  assert.equal(good.channel.channelTitle, "Cards");
  // Callers validate with validateChannelPick first; the update builder only
  // stores a channel it can normalize (id + title required).
  assert.throws(() => buildDraftChannelUpdate({}, { channelId: "", channelTitle: "" }), /not connected/i);
});

test("a stored pick for a channel that was removed falls back to the category default", () => {
  const draft = {
    items: [{ title: "1:64 diecast car, loose", category: "diecast" }],
    youtubeChannelId: "UC-removed-test",
    youtubeChannelTitle: "Removed Channel",
    youtubeChannelSource: "manual",
  };
  const resolved = resolveDraftChannel({ draft, channels: CHANNELS, mapping: MAPPING });
  assert.equal(resolved.channel.channelTitle, "Diecast");
  assert.equal(resolved.source, "category-default");
});

// --- Step 2: pick storage on the video draft (real draft files in a tmp DATA_DIR) ---
const fakeFetch = async () =>
  new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });

const { createDraft, getDraft, setDraftYouTubeChannel, listYouTubeChannelOptions } = require("../lib/videoDraft");

const cardItem = {
  id: "yt-test-card-1",
  title: "1999 trading card, holo",
  set: "Test Set",
  cardNumber: "12/120",
  condition: "Near Mint",
  priceMedian: 25,
  priceSource: "eBay sold",
  lane: "trading_cards",
  category: "trading_cards",
  imageUrl: "https://store.example/item/12/photo.jpg",
  storeUrl: "https://store.example/item/12",
};
const diecastItem = {
  id: "yt-test-diecast-1",
  title: "1:64 diecast car, loose",
  lane: "diecast",
  category: "diecast",
  imageUrl: "https://store.example/item/64/photo.jpg",
  storeUrl: "https://store.example/item/64",
};

test("createDraft stores the category-default YouTube pick with the draft", async () => {
  const draft = await createDraft({
    items: [cardItem],
    channel: { id: "ch-cards", name: "Cards", niche: "cards", group: "Cards", status: "not_connected" },
    format: "short",
    tenantId: "tenant-yt-test",
    ownerUserId: "user-yt-test",
    fetchImpl: fakeFetch,
    youtubeChannels: CHANNELS,
  });
  assert.equal(draft.youtubeChannelId, "UC-cards-test");
  assert.equal(draft.youtubeChannelTitle, "Cards");
  assert.equal(draft.youtubeChannelSource, "category-default");
  assert.equal(draft.youtubeChannel.channelId, "UC-cards-test");
  assert.ok(draft.youtubeChannelUpdatedAt);
  const stored = await getDraft(draft.id);
  assert.equal(stored.youtubeChannelId, "UC-cards-test");
});

test("createDraft honors an explicit YouTube pick even against the category default", async () => {
  const draft = await createDraft({
    items: [cardItem], // category default would be Cards
    channel: { id: "ch-cards", name: "Cards", niche: "cards", group: "Cards", status: "not_connected" },
    format: "short",
    tenantId: "tenant-yt-test",
    ownerUserId: "user-yt-test",
    fetchImpl: fakeFetch,
    youtubeChannels: CHANNELS,
    youtubeChannelId: "UC-retro-test",
  });
  assert.equal(draft.youtubeChannelId, "UC-retro-test");
  assert.equal(draft.youtubeChannelTitle, "Retro Toys");
  assert.equal(draft.youtubeChannelSource, "manual");
});

test("createDraft rejects a YouTube pick that is not connected", async () => {
  await assert.rejects(
    () =>
      createDraft({
        items: [cardItem],
        channel: { id: "ch-cards", name: "Cards", niche: "cards", group: "Cards", status: "not_connected" },
        format: "short",
        tenantId: "tenant-yt-test",
        ownerUserId: "user-yt-test",
        fetchImpl: fakeFetch,
        youtubeChannels: CHANNELS,
        youtubeChannelId: "UC-unconnected",
      }),
    /not connected/i,
  );
});

test("unknown category stores no pick — Josh chooses, nothing is guessed", async () => {
  const draft = await createDraft({
    items: [{ ...cardItem, id: "yt-test-other-1", lane: "kitchen", category: "kitchen", title: "Wooden spoon" }],
    channel: null,
    format: "short",
    tenantId: "tenant-yt-test",
    ownerUserId: "user-yt-test",
    fetchImpl: fakeFetch,
    youtubeChannels: CHANNELS,
  });
  assert.equal(draft.youtubeChannelId, null);
  assert.equal(draft.youtubeChannelSource, null);
});

test("a draft's YouTube pick can be changed later and stays stored with the draft", async () => {
  const draft = await createDraft({
    items: [cardItem],
    channel: { id: "ch-cards", name: "Cards", niche: "cards", group: "Cards", status: "not_connected" },
    format: "short",
    tenantId: "tenant-yt-test",
    ownerUserId: "user-yt-test",
    fetchImpl: fakeFetch,
    youtubeChannels: CHANNELS,
  });
  assert.equal(draft.youtubeChannelId, "UC-cards-test");

  const changed = await setDraftYouTubeChannel(draft.id, "UC-diecast-test", { youtubeChannels: CHANNELS });
  assert.equal(changed.youtubeChannelId, "UC-diecast-test");
  assert.equal(changed.youtubeChannelTitle, "Diecast");
  assert.equal(changed.youtubeChannelSource, "manual");

  const stored = await getDraft(draft.id);
  assert.equal(stored.youtubeChannelId, "UC-diecast-test");

  // Change again back to Cards, then to a never-connected id (rejected).
  const back = await setDraftYouTubeChannel(draft.id, "UC-cards-test", { youtubeChannels: CHANNELS });
  assert.equal(back.youtubeChannelId, "UC-cards-test");
  await assert.rejects(
    () => setDraftYouTubeChannel(draft.id, "UC-unconnected", { youtubeChannels: CHANNELS }),
    /not connected/i,
  );
  const still = await getDraft(draft.id);
  assert.equal(still.youtubeChannelId, "UC-cards-test");

  // Unknown draft id returns null, not a throw.
  assert.equal(await setDraftYouTubeChannel("no-such-draft", "UC-cards-test", { youtubeChannels: CHANNELS }), null);
});

test("channel options for the picker list connected channels only, safe metadata", async () => {
  const options = await listYouTubeChannelOptions({ youtubeChannels: CHANNELS });
  assert.deepEqual(options.map((c) => c.channelTitle), ["Cards", "Diecast", "Retro Toys"]);
  assert.equal(JSON.stringify(options).includes("secret"), false);
});

// --- Step 4: Buddy tool video_draft_channel (real tool handler + real draft files) ---
const { loadTsModule } = require("./helpers/load-ts");
const buddyTools = loadTsModule("lib/buddy/tools.ts");
const { listDrafts } = require("../lib/videoDraft");

const buddyDeps = {
  listYouTubeChannels: async () => CHANNELS,
  getVideoDraft: async (id) => getDraft(id),
  listVideoDrafts: async () => listDrafts("tenant-yt-test"),
  setVideoDraftChannel: async (id, channelId) => {
    try {
      const draft = await setDraftYouTubeChannel(id, channelId, { source: "manual", youtubeChannels: CHANNELS });
      return { ok: true, draft };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  },
};

test("Buddy video_draft_channel list shows connected channels and the draft's current pick", async () => {
  const draft = await createDraft({
    items: [cardItem],
    channel: { id: "ch-cards", name: "Cards", niche: "cards", group: "Cards", status: "not_connected" },
    format: "short",
    tenantId: "tenant-yt-test",
    ownerUserId: "user-yt-test",
    fetchImpl: fakeFetch,
    youtubeChannels: CHANNELS,
  });
  const r = await buddyTools.runTool("video_draft_channel", { action: "list", draftId: draft.id }, buddyDeps);
  assert.equal(r.result.ok, true);
  assert.deepEqual(r.result.channels.map((c) => c.channelTitle), ["Cards", "Diecast", "Retro Toys"]);
  assert.equal(r.result.draft.currentChannel, "Cards");
  assert.equal(r.result.draft.source, "category-default");
  assert.equal(JSON.stringify(r).includes("secret"), false);
  assert.equal(JSON.stringify(r).includes("accessToken"), false);
});

test("Buddy video_draft_channel set changes the pick and it survives a reload", async () => {
  const draft = await createDraft({
    items: [diecastItem],
    channel: { id: "ch-diecast", name: "Diecast", niche: "diecast", group: "Diecast", status: "not_connected" },
    format: "short",
    tenantId: "tenant-yt-test",
    ownerUserId: "user-yt-test",
    fetchImpl: fakeFetch,
    youtubeChannels: CHANNELS,
  });
  assert.equal(draft.youtubeChannelId, "UC-diecast-test");
  const r = await buddyTools.runTool("video_draft_channel", { action: "set", draftId: draft.id, channelId: "UC-cards-test" }, buddyDeps);
  assert.equal(r.result.ok, true);
  assert.equal(r.result.draft.youtubeChannelTitle, "Cards");
  assert.match(r.result.note, /nothing posts/i);
  const stored = await getDraft(draft.id);
  assert.equal(stored.youtubeChannelId, "UC-cards-test");
  assert.equal(stored.youtubeChannelSource, "manual");
});

test("Buddy video_draft_channel set refuses an unconnected channel and leaves the draft alone", async () => {
  const draft = await createDraft({
    items: [diecastItem],
    channel: { id: "ch-diecast", name: "Diecast", niche: "diecast", group: "Diecast", status: "not_connected" },
    format: "short",
    tenantId: "tenant-yt-test",
    ownerUserId: "user-yt-test",
    fetchImpl: fakeFetch,
    youtubeChannels: CHANNELS,
  });
  const r = await buddyTools.runTool("video_draft_channel", { action: "set", draftId: draft.id, channelId: "UC-unconnected" }, buddyDeps);
  assert.ok(r.result.error);
  assert.match(r.result.error, /not connected/i);
  const stored = await getDraft(draft.id);
  assert.equal(stored.youtubeChannelId, "UC-diecast-test");
});

test("Buddy video_draft_channel set needs both draftId and channelId", async () => {
  const missingDraft = await buddyTools.runTool("video_draft_channel", { action: "set", channelId: "UC-cards-test" }, buddyDeps);
  assert.match(missingDraft.result.error, /draftId/i);
  const missingChannel = await buddyTools.runTool("video_draft_channel", { action: "set", draftId: "some-draft" }, buddyDeps);
  assert.match(missingChannel.result.error, /channelId/i);
  const badAction = await buddyTools.runTool("video_draft_channel", { action: "explode" }, buddyDeps);
  assert.match(badAction.result.error, /list|set/i);
});

test("Buddy video_draft_channel refuses secrets in args like every other tool", async () => {
  const r = await buddyTools.runTool("video_draft_channel", { action: "list", refreshToken: "secret-token-value" }, buddyDeps);
  assert.ok(r.result.error);
  assert.match(JSON.stringify(r), /token|secret/i);
});

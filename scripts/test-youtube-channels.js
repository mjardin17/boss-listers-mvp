"use strict";
// scripts/test-youtube-channels.js
// Tests for the per-channel YouTube slots and the video-draft channel picker
// (lib/youtubeChannels.js). Real data only: fixtures are generic test items
// and channel metadata — never a real listing, never tokens.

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

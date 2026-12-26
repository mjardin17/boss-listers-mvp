"use strict";
// tests/channelRoutingCheck.test.js — Step 5 of JOB-VOICE-CAPTIONS
// Confirms card items route to the Cards channel and die-cast items route to
// the Diecast channel through lib/channelVideos.js, respects Joshua's renamed
// channel names from settings without hard-coding them, and confirms video
// drafts show the chosen channel.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { loadTsModule } = require("../scripts/helpers/load-ts");
const buddyTools = loadTsModule("lib/buddy/tools.ts");

const fakeFetch = async () =>
  new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });

test("card items route to Cards and die-cast items route to Diecast through lib/channelVideos.js, following settings renames without hard-coding", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bl-ch-route-"));
  const prev = process.env.DATA_DIR;
  process.env.DATA_DIR = tmpDir;

  try {
    // Reload channelVideos and videoDraft against the isolated DATA_DIR.
    delete require.cache[require.resolve("../lib/channelVideos")];
    delete require.cache[require.resolve("../lib/videoDraft")];
    const channelVideos = require("../lib/channelVideos");
    const videoDraft = require("../lib/videoDraft");

    // 1. Default channel names stay generic ("Cards" and "Diecast"), never hard-coded.
    const defaults = await channelVideos.listChannels();
    const defaultCards = defaults.find((c) => c.group === "Cards");
    const defaultDiecast = defaults.find((c) => c.group === "Diecast");
    assert.equal(defaultCards.name, "Cards");
    assert.equal(defaultDiecast.name, "Diecast");

    const cardItem = {
      id: "card-route-1",
      title: "2001 Bowman Chrome Ichiro Suzuki #351",
      set: "Bowman Chrome",
      cardNumber: "351",
      condition: "Near Mint",
      price: 38,
      lane: "trading_cards",
      category: "trading_cards",
      imageUrl: "https://example.com/ichiro.jpg",
    };
    const diecastItem = {
      id: "dc-route-1",
      title: "1969 Camaro Die-Cast 1:64",
      condition: "New in box",
      price: 14,
      lane: "diecast",
      category: "diecast",
      imageUrl: "https://example.com/camaro.jpg",
    };
    const otherItem = {
      id: "other-route-1",
      title: "Vintage brass desk lamp",
      condition: "Used",
      price: 25,
      imageUrl: "https://example.com/lamp.jpg",
    };

    // 2. Default routing before rename.
    assert.equal((await channelVideos.resolveChannelForItems([cardItem])).name, "Cards");
    assert.equal((await channelVideos.resolveChannelForItems([diecastItem])).name, "Diecast");
    assert.equal(await channelVideos.resolveChannelForItems([otherItem]), null);

    // 3. Joshua renames the two channels in settings (never hard-coded in source).
    await channelVideos.saveChannel({ ...defaultCards, name: "Outpost Card Vault" });
    await channelVideos.saveChannel({ ...defaultDiecast, name: "Outpost Diecast" });

    // 4. Drafts created without an explicit channel resolve through lib/channelVideos.js
    //    and display the chosen renamed channel on the draft.
    const cardDraft = await videoDraft.createDraft({
      items: [cardItem],
      format: "short",
      tenantId: "t-route",
      ownerUserId: "u-1",
      fetchImpl: fakeFetch,
    });
    assert.equal(cardDraft.channel.name, "Outpost Card Vault");
    assert.equal(cardDraft.channel.group, "Cards");
    assert.ok(cardDraft.description.includes("Outpost Card Vault"));

    const diecastDraft = await videoDraft.createDraft({
      items: [diecastItem],
      format: "short",
      tenantId: "t-route",
      ownerUserId: "u-1",
      fetchImpl: fakeFetch,
    });
    assert.equal(diecastDraft.channel.name, "Outpost Diecast");
    assert.equal(diecastDraft.channel.group, "Diecast");
    assert.ok(diecastDraft.description.includes("Outpost Diecast"));

    // Title-only die-cast item without explicit lane/category still routes to Diecast channel.
    const titleOnlyDiecast = {
      id: "dc-title-only",
      title: "Model car 1:64 die-cast racer",
      price: 9,
      imageUrl: "https://example.com/racer.jpg",
    };
    const titleDraft = await videoDraft.createDraft({
      items: [titleOnlyDiecast],
      format: "short",
      tenantId: "t-route",
      ownerUserId: "u-1",
      fetchImpl: fakeFetch,
    });
    assert.equal(titleDraft.channel.name, "Outpost Diecast");

    // Other item (no default) still creates cleanly with null channel so Joshua picks.
    const otherDraft = await videoDraft.createDraft({
      items: [otherItem],
      format: "short",
      tenantId: "t-route",
      ownerUserId: "u-1",
      fetchImpl: fakeFetch,
    });
    assert.equal(otherDraft.channel, null);

    // 5. Buddy make_video_draft routes via listVideoChannels + getVideoCategoryMapping.
    const buddyDeps = {
      listProducts: async () => [
        { sku: "CARD-1", title: cardItem.title, price: 38, lane: "trading_cards", category: "trading_cards", image_url: cardItem.imageUrl },
        { sku: "DC-1", title: diecastItem.title, price: 14, lane: "diecast", category: "diecast", image_url: diecastItem.imageUrl },
      ],
      listVideoChannels: () => channelVideos.listChannels(),
      getVideoCategoryMapping: () => channelVideos.getCategoryMapping(),
      createVideoDraft: (input) => videoDraft.createDraft({ ...input, tenantId: "t-route", ownerUserId: "u-1", fetchImpl: fakeFetch }),
    };

    const buddyCard = await buddyTools.runTool("make_video_draft", { option: "just", sku: "CARD-1" }, buddyDeps);
    assert.equal(buddyCard.result.ok, true);
    assert.equal(buddyCard.result.draft.channel, "Outpost Card Vault");

    const buddyDiecast = await buddyTools.runTool("make_video_draft", { option: "just", sku: "DC-1" }, buddyDeps);
    assert.equal(buddyDiecast.result.ok, true);
    assert.equal(buddyDiecast.result.draft.channel, "Outpost Diecast");
  } finally {
    if (prev === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prev;
    delete require.cache[require.resolve("../lib/channelVideos")];
    delete require.cache[require.resolve("../lib/videoDraft")];
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("source files do not hard-code renamed channel names and /stock + /video-drafts wire channel display", () => {
  const channelSrc = fs.readFileSync(path.join(process.cwd(), "lib", "channelVideos.js"), "utf8");
  assert.ok(!channelSrc.includes("Outpost Card Vault"), "lib/channelVideos.js must not hard-code Outpost Card Vault");
  assert.ok(!channelSrc.includes("Outpost Diecast"), "lib/channelVideos.js must not hard-code Outpost Diecast");

  const stockSrc = fs.readFileSync(path.join(process.cwd(), "pages", "stock.js"), "utf8");
  assert.ok(!stockSrc.includes('const channel = { name: "Cards"'), "pages/stock.js must not hard-code Cards channel for all items");

  const draftsUi = fs.readFileSync(path.join(process.cwd(), "app", "video-drafts", "page.tsx"), "utf8");
  assert.ok(draftsUi.includes("Shelfline review: {ch?.name"), "/video-drafts must clearly display the review channel on each draft");
  assert.ok(draftsUi.includes("YouTube channel for this video"), "/video-drafts must show the YouTube channel dropdown on each draft");
});

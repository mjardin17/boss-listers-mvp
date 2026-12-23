"use strict";
// tests/videoTracking.test.js — per-video tracked link + tracked/inferred sale attribution tests
const { test } = require("node:test");
const assert = require("node:assert/strict");
const os = require("node:os");
const path = require("node:path");
const fs = require("node:fs");

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bl-video-tracking-"));
process.env.DATA_DIR = tmpDir;
process.env.APP_URL = "https://boss.example";

delete require.cache[require.resolve("../lib/videoTracking")];
delete require.cache[require.resolve("../lib/videoDraft")];
delete require.cache[require.resolve("../lib/saleAttribution")];

const {
  registerVideoLink,
  getVideoLink,
  recordVideoLinkClick,
  buildTrackedListingUrl,
  buildPinnedComment,
} = require("../lib/videoTracking");
const { createDraft } = require("../lib/videoDraft");
const { attributeSale, orderUtm, orderRef } = require("../lib/saleAttribution");

const fakeFetch = async () =>
  new Response(JSON.stringify({ ok: true }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });

const sampleItem = {
  id: "item-pikachu-1",
  sku: "PKM-PIKA-25",
  title: "Pokemon Pikachu Holo 25/102",
  set: "Celebrations",
  cardNumber: "25/102",
  condition: "Near Mint",
  priceMedian: 18.5,
  lane: "trading_cards",
  category: "trading_cards",
  imageUrl: "https://store.example/pika.jpg",
  storeUrl: "https://store.example/listing/pika-25",
};

const cardsChannel = { id: "ch-cards", name: "Cards", niche: "cards", group: "Cards", status: "connected" };

test("createDraft creates a per-video tracked link and embeds it in description and pinnedComment", async () => {
  const draft = await createDraft({
    items: [sampleItem],
    channel: cardsChannel,
    format: "short",
    tenantId: "t-1",
    ownerUserId: "u-1",
    fetchImpl: fakeFetch,
  });

  assert.ok(draft.trackedLink, "draft must store trackedLink");
  assert.equal(draft.trackedLink.utm.source, "Cards");
  assert.equal(draft.trackedLink.utm.medium, "video");
  assert.equal(draft.trackedLink.utm.campaign, draft.id);
  assert.ok(draft.trackedLink.shortUrl.startsWith("https://boss.example/api/v/v_"));

  const trackedParsed = new URL(draft.trackedLink.trackedUrl);
  assert.equal(trackedParsed.origin + trackedParsed.pathname, "https://store.example/listing/pika-25");
  assert.equal(trackedParsed.searchParams.get("utm_source"), "Cards");
  assert.equal(trackedParsed.searchParams.get("utm_medium"), "video");
  assert.equal(trackedParsed.searchParams.get("utm_campaign"), draft.id);
  assert.equal(trackedParsed.searchParams.get("ref"), draft.trackedLink.code);

  assert.ok(draft.description.includes(draft.trackedLink.shortUrl), "description includes short tracked link");
  assert.ok(draft.pinnedComment.includes(draft.trackedLink.shortUrl), "pinnedComment includes short tracked link");

  const stored = await getVideoLink(draft.trackedLink.code);
  assert.ok(stored);
  assert.equal(stored.draftId, draft.id);
  assert.equal(stored.clicks, 0);
});

test("recordVideoLinkClick increments clicks and keeps target URL intact", async () => {
  const link = await registerVideoLink({
    draftId: "draft-click-1",
    channelName: "Diecast",
    items: [{ id: "hw-1", sku: "HW-CAMARO", title: "Hot Wheels Camaro", storeUrl: "https://ebay.com/itm/999" }],
    tenantId: "t-1",
  });
  assert.equal(link.clicks, 0);
  const after1 = await recordVideoLinkClick(link.code);
  const after2 = await recordVideoLinkClick(link.code);
  assert.equal(after1.clicks, 1);
  assert.equal(after2.clicks, 2);
  assert.ok(after2.lastClickedAt);
  assert.equal(await recordVideoLinkClick("invalid/code!"), null);
  assert.equal(await recordVideoLinkClick("v_doesnotexist"), null);
});

test("attributeSale attributes sale by video UTM to exact draft with confidence 'tracked'", async () => {
  const draft = await createDraft({
    items: [sampleItem],
    channel: cardsChannel,
    format: "short",
    tenantId: "t-1",
    ownerUserId: "u-1",
    fetchImpl: fakeFetch,
  });

  const order = {
    id: "ord-utm-1",
    sold_at: new Date(Date.now() + 3600_000).toISOString(),
    utm_source: "Cards",
    utm_medium: "video",
    utm_campaign: draft.id,
    order_items: [{ sku: "PKM-PIKA-25", title: sampleItem.title, quantity: 1 }],
  };

  const result = attributeSale(order, [draft]);
  assert.ok(result);
  assert.equal(result.confidence, "tracked");
  assert.equal(result.draftId, draft.id);
  assert.equal(result.channel, "Cards");
  assert.equal(result.medium, "video");
});

test("attributeSale attributes sale by video ref to exact draft with confidence 'tracked'", async () => {
  const draft = await createDraft({
    items: [sampleItem],
    channel: cardsChannel,
    format: "short",
    tenantId: "t-1",
    ownerUserId: "u-1",
    fetchImpl: fakeFetch,
  });

  const order = {
    id: "ord-ref-1",
    sold_at: new Date(Date.now() + 3600_000).toISOString(),
    raw_data: { ref: draft.trackedLink.ref },
    order_items: [{ sku: "OTHER-SKU", title: "Upsell item", quantity: 1 }],
  };

  const result = attributeSale(order, [], { drafts: [draft] });
  assert.ok(result);
  assert.equal(result.confidence, "tracked");
  assert.equal(result.draftId, draft.id);
  assert.equal(result.ref, draft.trackedLink.ref);
  assert.equal(orderRef(order), draft.trackedLink.ref);
});

test("attributeSale falls back to item + 7-day window with confidence 'inferred' when no UTM or ref", () => {
  const postedAt = "2026-12-10T18:00:00Z";
  const draft = {
    id: "draft-inferred-1",
    channel: { name: "Cards", niche: "cards" },
    format: "short",
    status: "published",
    publishedAt: postedAt,
    createdAt: postedAt,
    items: [{ id: "item-1", sku: "PKM-PIKA-25", title: "Pokemon Pikachu Holo 25/102" }],
    trackedLink: { code: "v_abc1234567", ref: "v_abc1234567" },
  };

  const within7Days = attributeSale(
    {
      sold_at: "2026-12-13T12:00:00Z",
      order_items: [{ sku: "pkm-pika-25", quantity: 1 }],
    },
    [],
    { drafts: [draft] }
  );
  assert.ok(within7Days);
  assert.equal(within7Days.confidence, "inferred");
  assert.equal(within7Days.draftId, "draft-inferred-1");
  assert.equal(within7Days.channel, "Cards");

  const tooLate = attributeSale(
    {
      sold_at: "2026-12-20T12:00:00Z",
      order_items: [{ sku: "PKM-PIKA-25", quantity: 1 }],
    },
    [],
    { drafts: [draft] }
  );
  assert.equal(tooLate, null);

  const beforePost = attributeSale(
    {
      sold_at: "2026-12-09T12:00:00Z",
      order_items: [{ sku: "PKM-PIKA-25", quantity: 1 }],
    },
    [],
    { drafts: [draft] }
  );
  assert.equal(beforePost, null);
});

test("buildTrackedListingUrl and buildPinnedComment handle missing URLs honestly", () => {
  assert.equal(buildTrackedListingUrl({ targetUrl: "javascript:alert(1)", channelName: "Cards", draftId: "d1" }), null);
  const noLinkComment = buildPinnedComment({ title: "Hot Wheels Skyline", shortUrl: null, itemCount: 1 });
  assert.doesNotMatch(noLinkComment, /https?:\/\//);
  assert.equal(orderUtm({ raw_data: { checkout: { utm_source: "Cards", utm_medium: "video", utm_campaign: "d-9" } } }).campaign, "d-9");
});

test("cleanup temp dir", () => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

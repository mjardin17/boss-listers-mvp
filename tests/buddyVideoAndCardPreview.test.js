"use strict";
// Fake-client tests for Step 2 item 5 (card_draft_preview) and Step 3
// (video, Make video two options, stock commercials, "We buy cards" banner,
// My Styles, video drafts list/manage, weekly video calendar, Shelfline handoff,
// and eBay listing video).
//
// Zero real network calls, zero real Supabase/eBay/Shelfline calls:
// in-memory fakes and temp directories only.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { loadTsModule } = require("../scripts/helpers/load-ts");

const auth = require("../lib/requireSession");
const shelflineClient = require("../lib/shelflineClient");
const ebayListingVideo = require("../lib/ebayListingVideo");
const tools = loadTsModule("lib/buddy/tools.ts");

function makeTempEnv(t, prefix) {
  const prevEnv = { ...process.env };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  process.env.DATA_DIR = path.join(dir, "data");
  process.env.STOCK_COMMERCIALS_DIR = path.join(dir, "stock-commercials");
  process.env.BUDDY_CHAT_DIR = path.join(dir, "buddy-chat");
  t.after(() => {
    process.env = prevEnv;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

function loadConfirmHandler() {
  const confirmPath = require.resolve("../pages/api/buddy/confirm.ts");
  delete require.cache[confirmPath];
  const handler = require(confirmPath).default;
  return async (body) => {
    const res = {
      statusCode: 200,
      setHeader() {},
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(payload) {
        this.body = payload;
        return this;
      },
    };
    await handler({ method: "POST", body, headers: {} }, res);
    return res;
  };
}

const makeStock = (sku, over = {}) => ({
  sku,
  tenant_id: "t1",
  title: "1999 Pikachu Base Set Holo Trading Card",
  price: 24.5,
  quantity: 1,
  condition: "Near Mint",
  category: "cards",
  lane: "cards",
  slug: sku.toLowerCase(),
  description: "Clean trading card.",
  image_url: "https://img.test/card-1.jpg",
  image_urls: ["https://img.test/card-1.jpg"],
  status: "active",
  created_at: "2026-01-01T00:00:00.000Z",
  ...over,
});

const validCard = (over = {}) => ({
  name: "Pikachu",
  set: "Base Set",
  number: "58/102",
  rarity: "Common",
  finish: "Non-Holo",
  language: "English",
  condition: "Near Mint",
  graded: false,
  ownerPrice: "12.50",
  quantity: 1,
  frontImageUrl: "https://img.test/front.jpg",
  backImageUrl: "https://img.test/back.jpg",
  ...over,
});

test("Step 2 item 5: card_draft_preview previews single card and raw lot read-only and blocks Base Set 2 Charizard 4/130", async () => {
  const deps = { listProducts: async () => [], listOrders: async () => [] };

  const single = await tools.runTool("card_draft_preview", { kind: "single", card: validCard() }, deps);
  assert.equal(single.action, undefined, "preview is read-only and never creates a Confirm card");
  assert.equal(single.result.ok, true);
  assert.equal(single.result.kind, "single");
  assert.equal(single.result.preview.categoryId, "183454");
  assert.equal(single.result.preview.ownerPrice, "12.50");
  assert.match(single.result.preview.title, /Pikachu/);
  assert.equal(single.result.errors.length, 0);

  const lot = await tools.runTool(
    "card_draft_preview",
    {
      kind: "lot",
      cards: [
        validCard({ name: "Squirtle", number: "63/102", ownerPrice: "4.00" }),
        validCard({ name: "Bulbasaur", number: "44/102", ownerPrice: "5.00" }),
      ],
    },
    deps,
  );
  assert.equal(lot.action, undefined);
  assert.equal(lot.result.ok, true);
  assert.equal(lot.result.kind, "lot");
  assert.equal(lot.result.preview.categoryId, "183455");
  assert.equal(lot.result.preview.ownerPrice, "9.00");

  // Blocked Base Set 2 Charizard 4/130 must be rejected.
  const zard = await tools.runTool(
    "card_draft_preview",
    {
      kind: "single",
      card: validCard({ name: "Charizard", set: "Base Set 2", number: "4/130", ownerPrice: "250.00" }),
    },
    deps,
  );
  assert.equal(zard.result.ok, false);
  assert.ok(zard.result.errors.some((e) => /blocked/i.test(e)));
});

test("Step 3: stock_commercial_options, stock_commercial_banner (We buy cards toggle), and stock_commercial_styles (My Styles)", async (t) => {
  makeTempEnv(t, "buddy-step3-settings-");
  const { probeBackgrounds } = require("../lib/stockCommercialRegistry");
  const { readBannerSettings, saveBannerSettings } = require("../lib/stockBannerSettings");
  const { listStyles, saveStyle, deleteStyle } = require("../lib/stockStyleSettings");

  const products = [
    makeStock("CARD-1"),
    makeStock("CARD-NOPHOTO", { image_url: "", image_urls: [] }),
    makeStock("ZARD-1", { title: "Pokemon Base Set 2 Charizard 4/130 Holo" }),
  ];

  const deps = {
    listProducts: async () => products,
    listOrders: async () => [],
    probeStockBackgrounds: () => probeBackgrounds(),
    readStockBanner: () => readBannerSettings("t1"),
    saveStockBanner: (banner) => saveBannerSettings("t1", banner),
    listStockStyles: () => listStyles("t1"),
    saveStockStyle: (style) => saveStyle("t1", style),
    deleteStockStyle: (id) => deleteStyle("t1", id),
  };

  // 1. Options shows both Make video options + categories + banner + styles + placement preview
  const opts = await tools.runTool("stock_commercial_options", { category: "cards", sku: "CARD-1" }, deps);
  assert.equal(opts.action, undefined);
  assert.deepEqual(
    opts.result.makeVideoOptions.map((o) => o.id),
    ["just", "stock"],
  );
  assert.equal(opts.result.placementPreview.ok, true);
  assert.equal(opts.result.placementPreview.category, "cards");
  assert.equal(opts.result.banner.mode, "off");

  // Placement preview rejects Base Set 2 Charizard 4/130 and photo-less items
  const zardOpts = await tools.runTool("stock_commercial_options", { sku: "ZARD-1" }, deps);
  assert.equal(zardOpts.result.placementPreview.ok, false);
  const noPhotoOpts = await tools.runTool("stock_commercial_options", { sku: "CARD-NOPHOTO" }, deps);
  assert.equal(noPhotoOpts.result.placementPreview.ok, false);

  // 2. "We buy cards" banner toggle (no Confirm card needed — local draft setting)
  const bannerOn = await tools.runTool(
    "stock_commercial_banner",
    { mode: "start-end", category: "cards", text: "WE BUY CARDS", contactLine: "Message us for offers" },
    deps,
  );
  assert.equal(bannerOn.action, undefined);
  assert.equal(bannerOn.result.ok, true);
  assert.equal(bannerOn.result.banner.mode, "start-end");
  assert.equal(bannerOn.result.banner.texts.cards, "WE BUY CARDS");
  assert.equal(bannerOn.result.banner.contactLine, "Message us for offers");

  // Trademark words are rejected in banner text
  const badBanner = await tools.runTool(
    "stock_commercial_banner",
    { mode: "whole", category: "cards", text: "WE BUY POKEMON" },
    deps,
  );
  assert.match(badBanner.result.error, /generic/i);

  // Toggle banner off
  const bannerOff = await tools.runTool("stock_commercial_banner", { enabled: false }, deps);
  assert.equal(bannerOff.result.ok, true);
  assert.equal(bannerOff.result.banner.mode, "off");

  // 3. My Styles: list, save, delete (cannot delete built-in ready-made style)
  const listed = await tools.runTool("stock_commercial_styles", { action: "list", category: "cards" }, deps);
  assert.equal(listed.result.ok, true);
  assert.ok(listed.result.styles.some((s) => s.ready && s.category === "cards"));

  const saved = await tools.runTool(
    "stock_commercial_styles",
    {
      action: "save",
      name: "Friday card drop",
      backgroundId: "cards-holo-sweep-1",
      introText: "Friday cards",
      outroText: "More cards weekly",
      fontSize: "big",
      speed: "fast",
      bannerMode: "whole",
      bannerText: "WE BUY CARDS",
    },
    deps,
  );
  assert.equal(saved.action, undefined);
  assert.equal(saved.result.ok, true);
  assert.equal(saved.result.style.name, "Friday card drop");
  assert.equal(saved.result.style.bannerMode, "whole");

  const delReady = await tools.runTool("stock_commercial_styles", { action: "delete", styleId: "ready-cards" }, deps);
  assert.match(delReady.result.error, /cannot be deleted/i);

  const delSaved = await tools.runTool(
    "stock_commercial_styles",
    { action: "delete", styleId: saved.result.style.id },
    deps,
  );
  assert.equal(delSaved.result.ok, true);
  assert.equal(delSaved.result.deletedName, "Friday card drop");
});

test("Step 3: make_video_draft covers both Make video options (just & stock single/roundup + My Styles) without Confirm card and blocks Charizard 4/130", async (t) => {
  makeTempEnv(t, "buddy-step3-make-");
  const { createDraft, listDrafts } = require("../lib/videoDraft");
  const { readBannerSettings, saveBannerSettings } = require("../lib/stockBannerSettings");
  const { listStyles, saveStyle } = require("../lib/stockStyleSettings");

  saveBannerSettings("t1", { mode: "start-end", texts: { cards: "WE BUY CARDS" }, contactLine: "Visit our shop" });
  const myStyle = saveStyle("t1", {
    name: "Sunday Drop",
    backgroundId: "cards-sparkle-burst-1",
    introText: "Sunday card drop",
    outroText: "Fresh singles weekly",
    fontSize: "big",
    speed: "calm",
    bannerMode: "whole",
    bannerText: "WE BUY CARDS",
  });

  const products = [
    makeStock("CARD-1", { title: "1999 Pikachu Base Set Card" }),
    makeStock("CARD-2", { title: "1999 Bulbasaur Base Set Card", image_url: "https://img.test/card-2.jpg" }),
    makeStock("CARD-3", { title: "1999 Squirtle Base Set Card", image_url: "https://img.test/card-3.jpg" }),
    makeStock("CAR-1", { title: "Hot Wheels 67 Camaro Die-Cast Car", category: "diecast", lane: "diecast", image_url: "https://img.test/car-1.jpg" }),
    makeStock("ZARD-4", { title: "Pokemon Base Set 2 Charizard 4/130 Holo", image_url: "https://img.test/zard.jpg" }),
  ];

  let localCommercialCalls = 0;
  const deps = {
    listProducts: async () => products,
    listOrders: async () => [],
    readStockBanner: () => readBannerSettings("t1"),
    listStockStyles: () => listStyles("t1"),
    listVideoChannels: async () => [{ id: "ch-cards", name: "Cards", niche: "cards", group: "Cards", status: "connected" }],
    createVideoDraft: (input) => createDraft({ ...input, tenantId: "t1", ownerUserId: "u1", fetchImpl: async () => ({ ok: false }) }),
    makeLocalCommercial: async (sku) => {
      localCommercialCalls += 1;
      return { ok: true, name: `${sku}_reel_9_16.mp4`, bytes: 50000, thumbnail: null };
    },
  };

  // Option 1: "just" ("Just this item") — creates draft directly, no Confirm card
  const justRes = await tools.runTool("make_video_draft", { option: "just", sku: "CARD-1", format: "short" }, deps);
  assert.equal(justRes.action, undefined, "draft video does not need Confirm card");
  assert.equal(justRes.result.ok, true);
  assert.equal(justRes.result.option, "just");
  assert.equal(justRes.result.draft.status, "drafting");

  // Option 2a: "stock" single item using saved My Style ("Sunday Drop")
  const stockSingle = await tools.runTool(
    "make_video_draft",
    { option: "stock", sku: "CARD-1", styleName: myStyle.name },
    deps,
  );
  assert.equal(stockSingle.action, undefined, "draft stock commercial does not need Confirm card");
  assert.equal(stockSingle.result.ok, true);
  assert.equal(stockSingle.result.mode, "single");
  assert.equal(stockSingle.result.styleUsed, "Sunday Drop");
  assert.equal(stockSingle.result.draft.stockCommercial.backgroundId, "cards-sparkle-burst-1");
  assert.equal(stockSingle.result.draft.stockCommercial.banner.mode, "whole");
  assert.equal(stockSingle.result.draft.stockCommercial.banner.text, "WE BUY CARDS");

  // Option 2b: "stock" 3-item roundup of ticked items
  const stockRoundup = await tools.runTool(
    "make_video_draft",
    { option: "stock", skus: ["CARD-1", "CARD-2", "CARD-3"], bannerMode: "start-end", scheduledFor: "2026-12-28" },
    deps,
  );
  assert.equal(stockRoundup.action, undefined);
  assert.equal(stockRoundup.result.ok, true);
  assert.equal(stockRoundup.result.mode, "roundup");
  assert.equal(stockRoundup.result.draft.scheduledFor, "2026-12-28");
  assert.equal(stockRoundup.result.draft.stockCommercial.itemLinks.length, 3);

  // Roundup rejects 2 items or mixed categories
  const twoItems = await tools.runTool("make_video_draft", { option: "stock", skus: ["CARD-1", "CARD-2"] }, deps);
  assert.match(twoItems.result.error, /3 to 6/);
  const mixedCats = await tools.runTool("make_video_draft", { option: "stock", skus: ["CARD-1", "CARD-2", "CAR-1"] }, deps);
  assert.match(mixedCats.result.error, /mixes categories/i);

  // Base Set 2 Charizard 4/130 is blocked in BOTH options and local_commercial
  for (const args of [
    { option: "just", sku: "ZARD-4" },
    { option: "stock", sku: "ZARD-4" },
    { option: "local_commercial", sku: "ZARD-4" },
  ]) {
    const blocked = await tools.runTool("make_video_draft", args, deps);
    assert.equal(blocked.action, undefined);
    assert.match(blocked.result.error, /can't be listed/i);
  }

  // Option 3: local_commercial (local file only, no Confirm card)
  const localMade = await tools.runTool("make_video_draft", { option: "local_commercial", sku: "CARD-1" }, deps);
  assert.equal(localMade.action, undefined);
  assert.equal(localMade.result.ok, true);
  assert.equal(localMade.result.posted, false);
  assert.equal(localCommercialCalls, 1);

  const savedDrafts = await listDrafts("t1", 20);
  assert.equal(savedDrafts.length, 3);
});

test("Step 3: video_drafts_list, video_draft_manage (approve/decline/schedule/variants), video_calendar, and Confirm-gated Shelfline send", async (t) => {
  makeTempEnv(t, "buddy-step3-queue-");
  const {
    createDraft,
    getDraft,
    listDrafts,
    markReadyForReview,
    markDeclined,
    scheduleDraft,
    updateDraftStatus,
  } = require("../lib/videoDraft");
  const { getSavedWeeklyCalendar, buildWeeklyCalendarDrafts } = require("../lib/weeklyVideoCalendar");

  const products = [
    makeStock("CARD-1", { title: "1999 Pikachu Base Set Card", price: 18 }),
    makeStock("CAR-1", { title: "Hot Wheels Redline Camaro", category: "diecast", lane: "diecast", price: 45, on_sale: true, compare_at_price: 60 }),
    makeStock("ZARD-4", { title: "Pokemon Base Set 2 Charizard 4/130 Holo", price: 300 }),
  ];
  const channels = [
    { id: "ch-cards", name: "Cards", niche: "cards", group: "Cards", status: "connected" },
    { id: "ch-diecast", name: "Diecast", niche: "diecast", group: "Diecast", status: "not_connected" },
  ];

  const draft = await createDraft({
    items: [{ id: "CARD-1", sku: "CARD-1", title: "1999 Pikachu Base Set Card", imageUrl: "https://img.test/card-1.jpg", priceMedian: 18 }],
    channel: channels[0],
    format: "short",
    tenantId: "t1",
    ownerUserId: "u1",
    fetchImpl: async () => ({ ok: false }),
  });

  const deps = {
    listProducts: async () => products,
    listOrders: async () => [],
    listVideoChannels: async () => channels,
    getVideoCategoryMapping: async () => ({ trading_cards: "Cards", diecast: "Diecast" }),
    listVideoDrafts: () => listDrafts("t1", 100),
    getVideoDraft: async (id) => {
      const d = await getDraft(id);
      return d && d.tenantId === "t1" ? d : null;
    },
    approveVideoDraft: (id) => markReadyForReview(id),
    declineVideoDraft: (id, reason) => markDeclined(id, reason),
    scheduleVideoDraft: (id, slot) => scheduleDraft(id, slot),
    updateVideoDraft: (id, updates) => updateDraftStatus(id, updates),
    resolveVideoSiteConnections: async () => ({
      youtube: { connected: true },
      tiktok: { connected: false },
      instagram: { connected: false },
    }),
    getSavedVideoCalendar: (weekStart) => getSavedWeeklyCalendar("t1", weekStart),
    buildWeeklyVideoCalendar: (input) =>
      buildWeeklyCalendarDrafts({
        ...input,
        tenantId: "t1",
        ownerUserId: "u1",
        fetchImpl: async () => ({ ok: false }),
      }),
    now: () => Date.parse("2026-12-23T15:00:00.000Z"),
  };

  // List & inspect
  const listRes = await tools.runTool("video_drafts_list", {}, deps);
  assert.equal(listRes.result.ok, true);
  assert.equal(listRes.result.total, 1);

  // Schedule on calendar
  const schedRes = await tools.runTool("video_draft_manage", { draftId: draft.id, action: "schedule", scheduledFor: "2026-12-25" }, deps);
  assert.equal(schedRes.action, undefined);
  assert.equal(schedRes.result.ok, true);
  assert.equal((await getDraft(draft.id)).scheduledFor, "2026-12-25");

  // Variants require approval first
  const preVar = await tools.runTool("video_draft_manage", { draftId: draft.id, action: "generate_variants" }, deps);
  assert.match(preVar.result.error, /Approve this video draft first/i);

  // Shelfline handoff requires approval first
  const preShelf = await tools.runTool("propose_send_video_to_shelfline", { draftId: draft.id }, deps);
  assert.equal(preShelf.action, undefined);
  assert.match(preShelf.result.error, /Approve this video draft first/i);

  // Approve -> marks ready_for_review (never publishes)
  const approved = await tools.runTool("video_draft_manage", { draftId: draft.id, action: "approve" }, deps);
  assert.equal(approved.result.ok, true);
  assert.equal((await getDraft(draft.id)).status, "ready_for_review");

  // Generate & approve per-site draft variants (still draft-only)
  const genVar = await tools.runTool("video_draft_manage", { draftId: draft.id, action: "generate_variants" }, deps);
  assert.equal(genVar.result.ok, true);
  assert.equal(genVar.result.variants.length, 3);
  const appVar = await tools.runTool("video_draft_manage", { draftId: draft.id, action: "approve_variant", site: "tiktok" }, deps);
  assert.equal(appVar.result.ok, true);
  assert.equal(appVar.result.variant.approved, true);

  // Send to Shelfline waits for Confirm card!
  let shelflineCalls = 0;
  t.mock.method(auth, "requireSession", async () => ({ tenantId: "t1", userId: "u1" }));
  t.mock.method(shelflineClient, "loadStoredSettingsIntoEnv", async () => {});
  t.mock.method(shelflineClient, "postDraft", async (payload) => {
    shelflineCalls += 1;
    return { ok: true, draftId: `sl-${payload.id}`, status: "queued" };
  });

  const shelfProp = await tools.runTool("propose_send_video_to_shelfline", { draftId: draft.id }, deps);
  assert.equal(shelfProp.action.type, "send_video_to_shelfline");
  assert.equal(shelflineCalls, 0, "must not call Shelfline before Confirm");

  const invokeConfirm = loadConfirmHandler();
  // Blocked on phone commandMode
  const phoneBlocked = await invokeConfirm({ action: shelfProp.action, commandMode: true });
  assert.equal(phoneBlocked.statusCode, 403);
  assert.equal(shelflineCalls, 0);

  const shelfConfirmed = await invokeConfirm({ action: shelfProp.action });
  assert.equal(shelfConfirmed.statusCode, 200);
  assert.equal(shelfConfirmed.body.ok, true);
  assert.equal(shelflineCalls, 1);
  assert.equal((await getDraft(draft.id)).shelflineDraftId, `sl-${draft.id}`);

  // Decline another draft
  const draft2 = await createDraft({
    items: [{ id: "CAR-1", sku: "CAR-1", title: "Hot Wheels Redline Camaro", imageUrl: "https://img.test/car-1.jpg" }],
    channel: channels[1],
    format: "short",
    tenantId: "t1",
    ownerUserId: "u1",
    fetchImpl: async () => ({ ok: false }),
  });
  const declined = await tools.runTool("video_draft_manage", { draftId: draft2.id, action: "decline", reason: "Not this week" }, deps);
  assert.equal(declined.result.ok, true);
  assert.equal((await getDraft(draft2.id)).status, "declined");

  // Weekly video calendar: "build" ("Build my week") creates drafts without Confirm card and skips Base Set 2 Charizard 4/130
  const calBuild = await tools.runTool("video_calendar", { action: "build", weekStart: "2026-12-21" }, deps);
  assert.equal(calBuild.action, undefined, "building draft calendar does not need Confirm card");
  assert.equal(calBuild.result.ok, true);
  assert.ok(calBuild.result.createdCount > 0);
  const allCalTitles = calBuild.result.calendar.slots.flatMap((s) => s.items.map((it) => it.title));
  assert.ok(allCalTitles.every((title) => !/base set 2.*charizard|charizard.*4\/130/i.test(title)));

  const calRead = await tools.runTool("video_calendar", { action: "read", weekStart: "2026-12-21" }, deps);
  assert.equal(calRead.result.ok, true);
  assert.equal(calRead.result.slotCount, calBuild.result.calendar.slots.length);
});

test("Step 3: ebay_listing_video (read/preview/poll) and propose_ebay_listing_video (Confirm-card gated live attach)", async (t) => {
  makeTempEnv(t, "buddy-step3-ebay-video-");

  const products = [
    makeStock("CARD-1", { ebay_listing_id: "112233445566", source: "ebay" }),
    makeStock("ZARD-4", { title: "Pokemon Base Set 2 Charizard 4/130 Holo", ebay_listing_id: "999999999999", source: "ebay" }),
  ];

  let sendCalls = 0;
  let currentSha = "a".repeat(64);
  t.mock.method(auth, "requireSession", async () => ({ tenantId: "t1", userId: "u1" }));
  t.mock.method(auth, "requireOwnerSession", async () => ({ tenantId: "t1", userId: "u1", owner: true }));
  t.mock.method(ebayListingVideo, "previewListingVideo", async ({ listing, videoPath }) => ({
    ok: true,
    listingKey: `listing:${listing.listingId || listing.sku}`,
    video: { name: "card-1_reel_9_16.mp4", bytes: 42000, sha256: currentSha },
    needsConversion: false,
    conversionReasons: [],
    approval: {
      approvalToken: "fake-hmac-token",
      approvalNonce: "fake-nonce",
      approvedAt: new Date().toISOString(),
      approvedListingKey: `listing:${listing.listingId || listing.sku}`,
      approvedListingId: listing.listingId || null,
      approvedSku: listing.sku || null,
      approvedOfferId: listing.offerId || null,
      approvedVideoSha256: currentSha,
    },
    videoPath,
  }));
  t.mock.method(ebayListingVideo, "sendVideoToEbayListing", async ({ approval }) => {
    sendCalls += 1;
    assert.equal(approval.approved, true);
    assert.equal(approval.confirm, ebayListingVideo.SEND_VIDEO_CONFIRM);
    return { ok: true, attached: true, videoId: "ebay-vid-123" };
  });

  const deps = {
    listProducts: async () => products,
    listOrders: async () => [],
    listEbayListingVideos: async (listing) => ({
      listingKey: `listing:${listing.listingId}`,
      videos: [{ name: "card-1_reel_9_16.mp4", relativePath: "commercial:card-1_reel_9_16.mp4" }],
      job: null,
    }),
    previewEbayListingVideo: ({ listing, videoPath }) =>
      ebayListingVideo.previewListingVideo({ listing, videoPath, tenantId: "t1", isOwner: true }),
    pollEbayListingVideo: async () => ({ ok: true, status: "LIVE", attached: true, videoId: "ebay-vid-123" }),
  };

  // List & preview are read-only
  const listed = await tools.runTool("ebay_listing_video", { action: "list", sku: "CARD-1" }, deps);
  assert.equal(listed.action, undefined);
  assert.equal(listed.result.ok, true);
  assert.equal(listed.result.videos.length, 1);

  const preview = await tools.runTool(
    "ebay_listing_video",
    { action: "preview", sku: "CARD-1", videoPath: "commercial:card-1_reel_9_16.mp4" },
    deps,
  );
  assert.equal(preview.action, undefined);
  assert.equal(preview.result.ok, true);

  // Blocked Base Set 2 Charizard 4/130 is refused before any Confirm card
  const zardRefused = await tools.runTool(
    "propose_ebay_listing_video",
    { sku: "ZARD-4", videoPath: "commercial:zard_reel_9_16.mp4" },
    deps,
  );
  assert.equal(zardRefused.action, undefined);
  assert.match(zardRefused.result.error, /can't be listed/i);

  // propose_ebay_listing_video waits for Confirm card and does NOT call sendVideoToEbayListing
  const prop = await tools.runTool(
    "propose_ebay_listing_video",
    { sku: "CARD-1", videoPath: "commercial:card-1_reel_9_16.mp4" },
    deps,
  );
  assert.equal(prop.action.type, "ebay_listing_video_send");
  assert.equal(prop.action.videoSha256, currentSha);
  assert.equal(sendCalls, 0, "must never upload/attach to eBay before Confirm");

  const invokeConfirm = loadConfirmHandler();
  // Blocked on phone commandMode
  const phoneBlocked = await invokeConfirm({ action: prop.action, commandMode: true });
  assert.equal(phoneBlocked.statusCode, 403);
  assert.equal(sendCalls, 0);

  // File swap detected -> 409 conflict, zero sends
  currentSha = "b".repeat(64);
  const staleRes = await invokeConfirm({ action: prop.action });
  assert.equal(staleRes.statusCode, 409);
  assert.equal(sendCalls, 0);

  // Exact file match -> Confirm sends video to eBay
  currentSha = prop.action.videoSha256;
  const okRes = await invokeConfirm({ action: prop.action });
  assert.equal(okRes.statusCode, 200);
  assert.equal(okRes.body.ok, true);
  assert.equal(okRes.body.videoId, "ebay-vid-123");
  assert.equal(sendCalls, 1);

  // Poll action works read-only
  const polled = await tools.runTool("ebay_listing_video", { action: "poll", sku: "CARD-1", idempotencyKey: "job-1" }, deps);
  assert.equal(polled.result.ok, true);
  assert.equal(polled.result.status, "LIVE");
});

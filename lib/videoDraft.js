"use strict";
// lib/videoDraft.js
// Builds a video draft from real item data for JOB-CHANNEL-VIDEOS.
// Reuses the existing commercial video maker (lib/commercialV7.js,
// lib/commercialSiteScripts.js) and lounge activity (lib/buddy/loungeActivity.js).
// Prices are suggestions only — never appraisals.
// Nothing uploads or posts from BossListers; the draft goes to Shelfline for review.

const path = require("path");
const { randomUUID } = require("node:crypto");
const {
  cleanProduct,
  scriptPrompt,
  fallbackScript,
  judgeScript,
  sitePlan,
  RATIOS,
  PRESETS,
} = require("./commercialV7");
const { writeSiteScript, fallbackSiteScript } = require("./commercialSiteScripts");
const { postLoungeActivity } = require("./buddy/loungeActivity");
const { registerVideoLink, buildPinnedComment } = require("./videoTracking");
const { buildStockCommercialProps } = require("./stockCommercialPlacement");
const { writeStockPreview } = require("./stockCommercialRegistry");
const { readBannerSettings } = require("./stockBannerSettings");
const { writeSpokenScript } = require("./voiceScriptWriter");
const { buildTimedCaptions } = require("./captions");
const { resolveChannelForItems } = require("./channelVideos");
const {
  mergeChannelOptions,
  defaultChannelForItems,
  validateChannelPick,
  buildDraftChannelUpdate,
} = require("./youtubeChannels");
const {
  DEFAULT_VOICE_ID,
  normalizeVoiceId,
  normalizeCaptionStyle,
  DEFAULT_CAPTION_STYLE,
} = require("./stockCommercials");
const { isListable } = require("./listingGuards");
const { buildLotCommercialProps } = require("./lotCommercial");

function getDataDir() {
  return process.env.DATA_DIR || path.join(process.cwd(), "data");
}

function getDraftsDir() {
  return path.join(getDataDir(), "videoDrafts");
}

// Format presets for the Make-video button.
// "short" = YouTube Shorts style vertical 15-45 seconds.
// "walkthrough" = longer YouTube-style walkthrough up to 600 seconds.
const FORMATS = {
  short: { label: "Short (15-45s)", site: "shorts", seconds: 30, maxSeconds: 45, ratio: "9:16" },
  walkthrough: { label: "Walkthrough (up to 10m)", site: "youtube", seconds: 60, maxSeconds: 600, ratio: "16:9" },
};

async function ensureInitialized() {
  await require("fs-extra").ensureDir(getDraftsDir());
}

function draftPath(id) { return path.join(getDraftsDir(), `${id}.json`); }

function clone(obj) { return JSON.parse(JSON.stringify(obj)); }

function cleanChannelId(value) { return String(value || "").trim().slice(0, 200); }

// YouTube channel options for the draft picker. Real data only:
// connected YouTube vault slots (safe metadata, never tokens) merged with
// registry channels Josh linked to a real YouTube channel id. Registry
// placeholders with no connected YouTube channel are not pickable targets.
async function listYouTubeChannelOptions({ ownerUserId, youtubeChannels, listYouTubeChannels } = {}) {
  let connected = [];
  try {
    if (Array.isArray(youtubeChannels)) connected = youtubeChannels;
    else if (typeof listYouTubeChannels === "function") connected = (await listYouTubeChannels()) || [];
    else if (ownerUserId) {
      connected = await require("./supabaseCredentials").listYouTubeChannels(process.env, ownerUserId);
    }
  } catch {
    connected = []; // vault unavailable — the picker shows what it can, never guesses
  }
  let registry = [];
  try {
    registry = await require("./channelVideos").listChannels();
  } catch {
    registry = [];
  }
  const registryLinked = (Array.isArray(registry) ? registry : []).filter((c) => c && cleanChannelId(c.youtubeChannelId));
  return mergeChannelOptions({ youtubeChannels: connected, registryChannels: registryLinked });
}

async function categoryMappingOrEmpty() {
  try {
    return await require("./channelVideos").getCategoryMapping();
  } catch {
    return {};
  }
}

// Pick the YouTube channel for a new draft: an explicit connected channelId
// (Josh picked) wins, otherwise the default is read from the item category
// via the editable category mapping. Always changeable afterwards; storing
// the pick never publishes anything.
async function resolveYouTubeChannelPick({ items, youtubeChannelId, youtubeChannels, listYouTubeChannels, ownerUserId }) {
  const options = await listYouTubeChannelOptions({ ownerUserId, youtubeChannels, listYouTubeChannels });
  const wanted = cleanChannelId(youtubeChannelId);
  if (wanted) {
    const check = validateChannelPick(wanted, options);
    if (!check.ok) {
      const error = new Error(check.error);
      error.statusCode = 400;
      throw error;
    }
    return { channel: check.channel, source: "manual" };
  }
  const mapping = await categoryMappingOrEmpty();
  const picked = defaultChannelForItems(items, options, mapping);
  return picked ? { channel: picked, source: "category-default" } : { channel: null, source: null };
}

// Change an existing draft's YouTube channel. Manual pick only (source
// "manual"), validated against real connected channels. Metadata only —
// never publishes; Josh's approval in Shelfline is still required.
async function setDraftYouTubeChannel(id, channelId, { source, youtubeChannels, listYouTubeChannels } = {}) {
  await ensureInitialized();
  const draft = await getDraft(id);
  if (!draft) return null;
  const options = await listYouTubeChannelOptions({ ownerUserId: draft.ownerUserId, youtubeChannels, listYouTubeChannels });
  const check = validateChannelPick(channelId, options);
  if (!check.ok) {
    const error = new Error(check.error);
    error.statusCode = 400;
    throw error;
  }
  const updates = buildDraftChannelUpdate(draft, check.channel, { source: source || "manual" });
  return updateDraftStatus(id, updates);
}

// Build a script from real item data. Never guesses prices or condition.
// item: { id, title, set, cardNumber, variant, condition, priceMedian, priceSource, imageUrl, storeUrl, lane, category }
// channel: { name, niche, group }
async function buildScript(item, channel, format, fetchImpl = fetch) {
  const product = cleanProduct({
    id: item.id,
    title: item.title || "Untitled item",
    price: item.priceMedian != null ? item.priceMedian : "",
    image: item.imageUrl || "",
    url: item.storeUrl || "",
    description: item.description || "",
    source: "seller-input",
  });

  // Build a truthful topic line from real item data.
  const parts = [];
  if (item.set && item.cardNumber) parts.push(`${item.set} #${item.cardNumber}`);
  if (item.variant) parts.push(item.variant);
  if (item.condition) parts.push(`condition: ${item.condition}`);
  if (item.priceMedian != null) parts.push(`recent sold around $${item.priceMedian.toFixed(2)}`);
  const topic = parts.length ? parts.join(" · ") : item.title;

  // Try the Gemini-backed site script writer first, fall back to local template.
  const siteResult = await writeSiteScript(product, format.site, {
    fetchImpl,
    style: channel?.niche === "diecast" ? "unboxing" : undefined,
  });

  // Compose scenes for the commercialV7 script builder.
  const scenes = (siteResult.beats || []).map((beat, i) => ({
    duration: Math.max(4, Math.round((format.seconds || 30) / 3)),
    voice: `Narrator ${i + 1}`,
    text: beat.voice || beat.headline || "",
    visual: beat.headline || "",
  }));

  const scriptResult = judgeScript({
    style: "talking-head",
    scenes,
    generatedBy: siteResult.generatedBy || "local-template",
  });

  return {
    script: scriptResult.script,
    score: scriptResult.score,
    topic,
    generatedBy: siteResult.generatedBy || "local-template",
    beats: siteResult.beats || [],
  };
}

// Compose a video draft from real item data.
// items: array of real items (one, several, or a whole batch)
// channel: chosen channel { id, name, niche, group, status }
// format: "short" or "walkthrough"
async function createDraft({
  items,
  channel,
  formatKey,
  format: formatParam,
  tenantId,
  ownerUserId,
  fetchImpl = fetch,
  generateText = null,
  voiceScript = null,
  voiceoverEnabled = undefined,
  captionsEnabled = undefined,
  voice = null,
  captionStyle = null,
  scheduledFor = null,
  calendarBucket = null,
  calendarWeekStart = null,
  calendarReason = null,
  stockCommercial = null,
  // Lot commercial (LOTS Step 3): draft payload for the AI Orchestra lot commercial maker —
  // the group photo 2s, each member item 2s, a 2s closing card. Validated up front; fails before any script or tracked link is created.
  lotCommercial = null,
  // YouTube channel picker: explicit connected channelId (Josh picked),
  // otherwise the pick defaults from the item category via the editable
  // category mapping. Always changeable later; never publishes.
  youtubeChannelId = null,
  youtubeChannels = null,
  listYouTubeChannels = null,
}) {
  await ensureInitialized();
  const id = randomUUID();
  const resolvedFormatKey = formatParam || formatKey || "short";
  const format = FORMATS[resolvedFormatKey];
  if (!format) throw new Error("Unknown video format.");
  if (!Array.isArray(items) || items.length === 0) throw new Error("At least one item is required.");

  // Stock commercial (JOB-STOCK-COMMERCIALS): validate placement up front —
  // real photo required, blocked-item guard, roundup counts/categories,
  // background category. Fails before any script or tracked link is created.
  let stockProps = null;
  if (stockCommercial) {
    if (resolvedFormatKey !== "short") throw new Error("Stock commercials are vertical shorts. Use the short format.");
    // Banner is off unless this request turns it on. Its contact line always
    // comes from the saved settings, never from the request. The rest of the
    // look (words, font size, speed) is whatever the Make video screen showed.
    const bannerMode = stockCommercial.bannerMode || "off";
    stockProps = buildStockCommercialProps({
      items,
      backgroundId: stockCommercial.backgroundId || null,
      mode: stockCommercial.mode || null,
      banner: bannerMode === "off" ? null : { ...readBannerSettings(tenantId), mode: bannerMode },
      look: stockCommercial,
    });
  }

  let lotProps = null;
  if (lotCommercial) {
    if (resolvedFormatKey !== "short") throw new Error("Lot commercials are vertical shorts. Use the short format.");
    lotProps = buildLotCommercialProps(lotCommercial); // throws plain-words errors (blocked items refused)
  }

  // Default channel by item category through lib/channelVideos.js (so renamed
  // channels in settings are picked up automatically, never hard-coded).
  // Always overridable when the caller passes an explicit channel.
  let chosenChannel = channel;
  if (!chosenChannel && items.length) {
    chosenChannel = await resolveChannelForItems(items);
  }

  // YouTube channel for this draft (Cards, Diecast, or any connected channel
  // Josh added). Stored with the draft; changeable any time; never publishes.
  const ytPick = await resolveYouTubeChannelPick({
    items,
    youtubeChannelId,
    youtubeChannels,
    listYouTubeChannels,
    ownerUserId,
  });
  const youtubeChannelFields = ytPick.channel
    ? buildDraftChannelUpdate(null, ytPick.channel, { source: ytPick.source })
    : {
        youtubeChannel: null,
        youtubeChannelId: null,
        youtubeChannelTitle: null,
        youtubeChannelSource: null,
        youtubeChannelUpdatedAt: null,
      };

  // Voiceover and Captions default ON for channel videos (and stock commercials)
  // unless explicitly toggled off by the user.
  const resolvedVoiceoverEnabled =
    voiceoverEnabled !== undefined
      ? Boolean(voiceoverEnabled)
      : stockCommercial?.voiceoverEnabled !== undefined
        ? Boolean(stockCommercial.voiceoverEnabled)
        : true;
  const resolvedCaptionsEnabled =
    captionsEnabled !== undefined
      ? Boolean(captionsEnabled)
      : stockCommercial?.captionsEnabled !== undefined
        ? Boolean(stockCommercial.captionsEnabled)
        : true;
  const rawVoice = voice ?? stockCommercial?.voice ?? null;
  const resolvedVoice = rawVoice ? normalizeVoiceId(rawVoice) : DEFAULT_VOICE_ID;
  const rawCaptionStyle = captionStyle ?? stockCommercial?.captionStyle ?? null;
  const resolvedCaptionStyle = rawCaptionStyle ? normalizeCaptionStyle(rawCaptionStyle) : { ...DEFAULT_CAPTION_STYLE };

  // Build scripts for each item (combined into one video for multi-item).
  const itemScripts = await Promise.all(items.map((item) => buildScript(item, chosenChannel, format, fetchImpl)));

  // Spoken voiceover script (15-45s, hook + real facts + plain closing, free
  // model router with template fallback). Blocked items never get a script.
  let spokenScript = null;
  const wantsVoiceScript = Boolean(stockProps || lotProps || voiceScript);
  if (wantsVoiceScript || items.every((it) => isListable(it))) {
    const voiceOpts = voiceScript && typeof voiceScript === "object" ? voiceScript : {};
    spokenScript = await writeSpokenScript({
      items,
      channel: chosenChannel,
      mode: stockProps?.mode || (items.length > 1 ? "roundup" : "single"),
      targetSeconds: voiceOpts.targetSeconds,
      hookVariantIndex: voiceOpts.hookVariantIndex,
      generateText,
      fetchImpl,
    });
  }

  // Timed captions built from the spoken script when Captions are enabled.
  let captionsLayer = null;
  if (resolvedCaptionsEnabled && spokenScript && spokenScript.spokenText) {
    captionsLayer = buildTimedCaptions({
      spokenScript,
      totalSeconds: stockProps ? Math.max(stockProps.totalSeconds, spokenScript.estimatedSeconds) : spokenScript.estimatedSeconds,
      captionStyle: resolvedCaptionStyle,
    });
    if (stockProps) {
      stockProps.captions = captionsLayer;
    }
  }

  // Title: at most 100 characters, with item count shown.
  const countSuffix = items.length > 1 ? ` (${items.length} items)` : "";
  const firstTitle = items[0]?.title || "Item video";
  let title = `${firstTitle}${countSuffix}`;
  if (stockProps && stockProps.mode === "roundup") {
    title = `This week's drop — ${stockProps.backgroundSpec.categoryLabel}${countSuffix}`;
  }
  if (lotProps) {
    title = lotProps.title; // the lot's own title — buyers see the lot, not a single item
  }
  if (title.length > 100) title = title.slice(0, 97).trimEnd() + "…";

  // Per-video short tracked link to the item's real listing
  // (utm_source = channel name, utm_medium = video, utm_campaign = draft id).
  const trackedLink = await registerVideoLink({
    draftId: id,
    channelName: chosenChannel?.name || "video",
    items,
    tenantId,
  });

  // Roundups carry one tracked link per item (all sharing this draft id as
  // the UTM campaign). Single stock commercials use the main link above,
  // exactly like a normal video draft.
  const stockItemLinks = [];
  if (stockProps && stockProps.mode === "roundup") {
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      const link = await registerVideoLink({
        draftId: id,
        channelName: chosenChannel?.name || "video",
        items: [item],
        tenantId,
        linkSeed: `${id}:${item.id || item.sku || i}`,
      });
      stockItemLinks.push({
        itemId: stockProps.segments[i]?.itemId || item.id || null,
        title: stockProps.segments[i]?.title || item.title || "",
        code: link?.code || null,
        shortUrl: link?.shortUrl || null,
        trackedUrl: link?.trackedUrl || null,
      });
    }
  }

  const pinnedComment = buildPinnedComment({
    title: firstTitle,
    shortUrl: trackedLink?.shortUrl || null,
    itemCount: items.length,
  });

  // Description: links back to the item via its tracked short link, no fake claims, prices are suggestions only.
  const storeLink = trackedLink?.shortUrl || items[0]?.storeUrl || "";
  const priceLines = lotProps
    ? `- ${lotProps.title}: $${lotProps.price.toFixed(2)} for the whole lot (one price)`
    : items
        .map((it) => {
          if (it.priceMedian != null) return `- ${it.title}: recent sold around $${it.priceMedian.toFixed(2)} (suggestion only, not an appraisal)`;
          return `- ${it.title}: price not yet established`;
        })
        .join("\n");
  const description = [
    `Video for ${chosenChannel?.name || "your channel"} · ${items.length} item${items.length === 1 ? "" : "s"}`,
    "",
    "Items:",
    items.map((it) => `- ${it.title}${it.set && it.cardNumber ? ` (${it.set} #${it.cardNumber})` : ""}${it.condition ? ` · ${it.condition}` : ""}`).join("\n"),
    "",
    priceLines ? `Recent sold data (suggestions only):\n${priceLines}` : "",
    "",
    stockProps
      ? `Stock commercial: ${stockProps.backgroundLabel} background (${stockProps.backgroundId}) — one reusable background, real item photos dropped in.`
      : lotProps
        ? `Lot commercial: group photo ${lotProps.mainSeconds}s, each item ${lotProps.itemSeconds}s, closing card ${lotProps.closingSeconds}s.`
        : "",
    "",
    stockProps && stockProps.mode === "roundup"
      ? `Items in this drop:\n${stockItemLinks.map((l) => `- ${l.title}: ${l.shortUrl || "link not available yet"}`).join("\n")}`
      : storeLink
        ? `See the items: ${storeLink}`
        : "",
    "",
    "Prices are suggestions only, not appraisals. Check each listing for real sold data.",
    "Made with BossListers.",
  ]
    .filter(Boolean)
    .join("\n");

  // Tags: channel default tags + item-specific tags.
  const tags = [...(chosenChannel?.defaultTags || [])];
  items.forEach((it) => {
    if (it.set) tags.push(`#${String(it.set).replace(/[^a-z0-9]/gi, "").slice(0, 20)}`);
  });
  tags.push("#BossListers", "#ProductSpotlight");

  // Thumbnail frame: first item's image URL.
  const thumbnailFrame = lotProps?.main_photo || items[0]?.imageUrl || null;

  // Video file path: will be produced by the clipper/renderer; draft records the intended path.
  const videoFilePath = path.join(getDraftsDir(), `${id}.mp4`);

  // Stock commercial summary + render props + preview still (upgrade b).
  // The mp4 itself is rendered on demand (scripts/render-stock-commercial.mjs
  // or the Remotion composition) from these props over the reused background.
  let stockSummary = null;
  if (stockProps) {
    const propsPath = path.join(getDraftsDir(), `${id}.stock-props.json`);
    await require("fs-extra").writeJson(
      propsPath,
      { commercial: { ...stockProps, background: stockProps.backgroundSpec } },
      { spaces: 2 }
    );
    const preview = writeStockPreview(stockProps, { fileName: `draft-${id}.svg` });
    stockSummary = {
      mode: stockProps.mode,
      backgroundId: stockProps.backgroundId,
      backgroundLabel: stockProps.backgroundLabel,
      category: stockProps.category,
      pattern: stockProps.pattern,
      backgroundSeconds: stockProps.seconds,
      segmentSeconds: stockProps.segmentSeconds,
      totalSeconds: stockProps.totalSeconds,
      introText: stockProps.introText,
      outroText: stockProps.outroText,
      speed: stockCommercial?.speed || "normal",
      voice: resolvedVoice,
      voiceoverEnabled: resolvedVoiceoverEnabled,
      captionsEnabled: resolvedCaptionsEnabled,
      captionStyle: resolvedCaptionStyle,
      safeArea: stockProps.safeArea,
      captionHook: stockProps.segments[0]?.captionHook || null,
      previewFrame: preview.publicUrl,
      propsPath,
      segments: stockProps.segments.map((s) => ({
        itemId: s.itemId,
        title: s.title,
        priceText: s.priceText,
        shippingLine: s.shippingLine,
        badgeText: s.badgeText,
        photoUrl: s.photoUrl,
        startSecond: s.startSecond,
        durationSecond: s.durationSecond,
      })),
      itemLinks: stockItemLinks,
      ...(stockProps.banner ? { banner: { mode: stockProps.banner.mode, text: stockProps.banner.text } } : {}),
    };
  }

  let lotSummary = null;
  if (lotProps) {
    const lotPropsPath = path.join(getDraftsDir(), `${id}.lot-props.json`);
    await require("fs-extra").writeJson(lotPropsPath, { commercial: lotProps }, { spaces: 2 });
    lotSummary = {
      kind: "lot-commercial",
      title: lotProps.title,
      main_photo: lotProps.main_photo,
      items: lotProps.items,
      price: lotProps.price,
      mainSeconds: lotProps.mainSeconds,
      itemSeconds: lotProps.itemSeconds,
      closingSeconds: lotProps.closingSeconds,
      closingCard: lotProps.closingCard,
      totalSeconds: lotProps.totalSeconds,
      segments: lotProps.segments,
      propsPath: lotPropsPath,
    };
  }

  const normalizedItems = items.map((it) => {
    const ebayListingId = it.ebayListingId || it.ebay_listing_id || it.listingId || extractEbayItemIdFromUrl(it.ebayUrl || it.storeUrl || it.listingUrl) || null;
    const ebayOfferId = it.ebayOfferId || it.ebay_offer_id || it.offerId || null;
    const listedOnEbay = Boolean(it.listedOnEbay || ebayListingId || ebayOfferId || it.source === "ebay");
    return {
      id: it.id,
      sku: it.sku || null,
      title: it.title,
      set: it.set,
      cardNumber: it.cardNumber,
      condition: it.condition,
      priceMedian: it.priceMedian,
      priceSource: it.priceSource,
      lane: it.lane,
      category: it.category || it.lane || null,
      imageUrl: it.imageUrl || it.photoUrl || null,
      storeUrl: it.storeUrl || it.listingUrl || null,
      slug: it.slug || null,
      ebayListingId: ebayListingId ? String(ebayListingId).trim() : null,
      ebayOfferId: ebayOfferId ? String(ebayOfferId).trim() : null,
      listedOnEbay,
    };
  });

  const draft = {
    id,
    tenantId,
    ownerUserId,
    channel: chosenChannel ? { id: chosenChannel.id, name: chosenChannel.name, niche: chosenChannel.niche, group: chosenChannel.group, status: chosenChannel.status } : null,
    ...youtubeChannelFields,
    format: resolvedFormatKey,
    formatLabel: format.label,
    status: "drafting",
    title,
    titleLength: title.length,
    titleMax: 100,
    description,
    pinnedComment,
    trackedLink,
    tags,
    thumbnailFrame,
    videoFilePath,
    items: normalizedItems,
    scripts: itemScripts,
    spokenScript,
    voiceoverEnabled: resolvedVoiceoverEnabled,
    captionsEnabled: resolvedCaptionsEnabled,
    voice: resolvedVoice,
    captionStyle: resolvedCaptionStyle,
    captions: captionsLayer
      ? {
          cueCount: captionsLayer.cueCount,
          durationSeconds: captionsLayer.durationSeconds,
          style: captionsLayer.style,
          timingSource: captionsLayer.timingSource,
          cues: captionsLayer.cues,
        }
      : null,
    scheduledFor: scheduledFor || null,
    calendarBucket: calendarBucket || null,
    calendarWeekStart: calendarWeekStart || null,
    calendarReason: calendarReason || null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    publishedAt: null,
    shelflineDraftId: null,
    shelflineStatus: null,
    shelflineError: null,
    ebayListing: extractDraftEbayListing({ items: normalizedItems, stockCommercial: stockSummary, title }),
    ebayListingVideo: null,
    ...(stockSummary ? { kind: "stock-commercial", stockCommercial: stockSummary } : {}),
    ...(lotSummary ? { kind: "lot-commercial", lotCommercial: lotSummary } : {}),
  };

  await require("fs-extra").writeJson(draftPath(id), draft, { spaces: 2 });

  // Post to lounge.
  await postLoungeActivity({
    source: "bosslisters",
    kind: "video_draft",
    title: `Video draft created: ${title}`,
    text: `${items.length} item${items.length === 1 ? "" : "s"} for ${chosenChannel?.name || "a channel"} · format: ${format.label}`,
    outcome: "worked",
    link: `/video-drafts/${id}`,
  }).catch(() => {}); // never break the app if the lounge is offline

  return clone(draft);
}

async function getDraft(id) {
  await ensureInitialized();
  try {
    const data = await require("fs-extra").readJson(draftPath(id));
    return clone(data);
  } catch (err) {
    if (err.code === "ENOENT") return null;
    throw err;
  }
}

async function listDrafts(tenantId, limit = 50) {
  await ensureInitialized();
  const fs = require("fs-extra");
  const draftsDir = getDraftsDir();
  let files = [];
  try { files = await fs.readdir(draftsDir); } catch { return []; }
  const drafts = [];
  for (const file of files.filter((f) => f.endsWith(".json"))) {
    try {
      const d = await fs.readJson(path.join(draftsDir, file));
      if (!tenantId || d.tenantId === tenantId) drafts.push(d);
    } catch { /* skip unreadable */ }
  }
  drafts.sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
  return drafts.slice(0, limit).map(clone);
}

async function updateDraftStatus(id, updates) {
  await ensureInitialized();
  const fs = require("fs-extra");
  let draft;
  try { draft = await fs.readJson(draftPath(id)); } catch { return null; }
  const next = { ...draft, ...updates, updatedAt: new Date().toISOString() };
  await fs.writeJson(draftPath(id), next, { spaces: 2 });
  return clone(next);
}

async function markReadyForReview(id) {
  return updateDraftStatus(id, { status: "ready_for_review" });
}

async function markApproved(id) {
  return updateDraftStatus(id, { status: "approved" });
}

async function markPublished(id, videoUrl) {
  return updateDraftStatus(id, {
    status: "published",
    publishedVideoUrl: videoUrl,
    publishedAt: new Date().toISOString(),
  });
}

async function markFailed(id, reason) {
  return updateDraftStatus(id, { status: "failed", shelflineError: reason });
}

async function markDeclined(id, reason) {
  return updateDraftStatus(id, {
    status: "declined",
    declineReason: String(reason || "Declined by owner").trim().slice(0, 300),
  });
}

const APPROVED_DRAFT_STATUSES = new Set(["ready_for_review", "approved", "published"]);

function extractEbayItemIdFromUrl(url) {
  const s = String(url || "").trim();
  if (!s) return null;
  const m = /ebay\.com\/itm\/(?:[^/?#]+\/)?(\d{8,16})(?:[/?#]|$)/i.exec(s);
  return m ? m[1] : null;
}

function isDraftApproved(draft) {
  return Boolean(draft && APPROVED_DRAFT_STATUSES.has(String(draft.status || "").trim().toLowerCase()));
}

/**
 * Returns the single eBay listing this video draft belongs to, or null if it is
 * a multi-item roundup or does not belong to an eBay listing.
 */
function extractDraftEbayListing(draft) {
  if (!draft || typeof draft !== "object") return null;
  if (draft.stockCommercial?.mode === "roundup") return null;
  const items = Array.isArray(draft.items) ? draft.items : [];
  if (items.length > 1) return null;

  const explicit = draft.ebayListing && typeof draft.ebayListing === "object" ? draft.ebayListing : null;
  const item = items[0] || null;

  const listingId = String(
    explicit?.listingId ||
      explicit?.ebayListingId ||
      item?.ebayListingId ||
      item?.ebay_listing_id ||
      item?.listingId ||
      extractEbayItemIdFromUrl(item?.ebayUrl || item?.storeUrl || item?.listingUrl) ||
      ""
  ).trim() || null;
  const offerId = String(
    explicit?.offerId ||
      explicit?.ebayOfferId ||
      item?.ebayOfferId ||
      item?.ebay_offer_id ||
      item?.offerId ||
      ""
  ).trim() || null;
  const listedOnEbay = Boolean(
    explicit?.listedOnEbay ||
      listingId ||
      offerId ||
      item?.listedOnEbay ||
      item?.source === "ebay"
  );
  if (!listedOnEbay) return null;

  const sku = String(explicit?.sku || item?.sku || (typeof item?.id === "string" ? item.id : "") || "").trim() || null;
  if (!listingId && !offerId && !sku) return null;

  return {
    listingId,
    sku,
    offerId,
    title: String(explicit?.title || item?.title || draft.title || "").trim() || null,
    slug: String(explicit?.slug || item?.slug || "").trim() || null,
    listedOnEbay: true,
  };
}

async function recordDraftEbayVideoState(id, ebayVideoState) {
  if (!id) return null;
  return updateDraftStatus(id, {
    ebayListingVideo: {
      ...(ebayVideoState || {}),
      updatedAt: new Date().toISOString(),
    },
  });
}

async function scheduleDraft(id, scheduledFor) {
  if (scheduledFor === null || scheduledFor === "") {
    return updateDraftStatus(id, { scheduledFor: null });
  }
  const clean = String(scheduledFor).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(clean) || !Number.isFinite(Date.parse(`${clean}T12:00:00Z`))) {
    throw new Error("Pick a real calendar date in YYYY-MM-DD format.");
  }
  return updateDraftStatus(id, { scheduledFor: clean });
}

module.exports = {
  FORMATS,
  APPROVED_DRAFT_STATUSES,
  getDraftsDir,
  ensureInitialized,
  createDraft,
  getDraft,
  listDrafts,
  updateDraftStatus,
  listYouTubeChannelOptions,
  setDraftYouTubeChannel,
  markReadyForReview,
  markApproved,
  markPublished,
  markFailed,
  markDeclined,
  scheduleDraft,
  isDraftApproved,
  extractDraftEbayListing,
  recordDraftEbayVideoState,
  buildScript,
};

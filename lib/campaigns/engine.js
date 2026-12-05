// lib/campaigns/engine.js
// Plans a social campaign from inventory the seller already has.
// Captions use listing facts only and are checked against commercialV7's banned-claims list.
// Creatives are chosen, not invented: the PC commercial maker when it is present,
// otherwise the card showcase reel when the card facts are complete, otherwise the photo.
// Nothing here posts. runBatch calls the existing posters only for an approved batch
// whose confirm phrase is PUBLISH_LIVE.

const crypto = require("crypto");
const { complianceCheck, captionPack } = require("../commercialV7");
const { plainDescription, buildMakeRequest } = require("../commercialMaker");
const { itemPostCaption, PUBLISH_CONFIRM } = require("../socialMediaPosters");
const { metaCondition } = require("../metaFeed");
const { buildCardShowcaseProps, getMissingCardShowcaseFacts } = require("../video-studio/cardShowcase");

const PLATFORMS = ["tiktok", "reels", "shorts"];
const DEFAULT_LIMITS = { tiktok: 3, reels: 2, shorts: 2 };
const MAX_DAILY = 8;
const DEFAULT_DAYS = 14;
const MAX_DAYS = 60;
const NEW_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;
const DEFAULT_STORE_URL = "https://jardinsoutpost.pages.dev";
const CAPTION_MAX = { tiktok: 2200, reels: 2200, shorts: 5000 };
const SHORTS_NOTE = "YouTube Shorts posting by URL is not wired. The caption is ready. Nothing was posted.";

function inputError(message) {
  const err = new Error(message);
  err.statusCode = 400;
  throw err;
}

function clip(text, max) {
  const value = String(text || "").trim();
  if (value.length <= max) return value;
  const cut = value.slice(0, max);
  const word = cut.replace(/\s+\S*$/, "").trim();
  return word || cut.trim();
}

function factualText(text) {
  const raw = String(text || "").replace(/\s+/g, " ").trim();
  if (!raw) return { text: "", stripped: [] };
  const parts = raw.split(/(?<=[.!?])\s+/);
  const kept = [];
  const stripped = [];
  for (const part of parts) {
    const check = complianceCheck(part);
    if (check.ok) kept.push(part);
    else stripped.push(...check.hits.map((hit) => hit.term));
  }
  if (kept.length) return { text: kept.join(" ").trim(), stripped };
  let out = raw;
  for (const term of stripped) out = out.split(term).join(" ");
  out = out.replace(/\s+/g, " ").replace(/\s+([,.!?])/g, "$1").trim();
  if (out && complianceCheck(out).ok) return { text: out, stripped };
  return { text: "", stripped };
}

function normalizeItem(row) {
  if (!row || typeof row !== "object") return { sku: "", title: "", price: NaN, status: "active" };
  const quantity = row.quantity == null || row.quantity === "" ? null : Number(row.quantity);
  const shipping = row.shipping_cost == null || row.shipping_cost === "" ? null : Number(row.shipping_cost);
  let cardDetails = row.card_details || row.cardDetails || null;
  if (typeof cardDetails === "string") {
    try { cardDetails = JSON.parse(cardDetails); } catch { cardDetails = null; }
  }
  return {
    sku: String(row.sku || "").trim(),
    title: row.title || "",
    description: row.description || "",
    price: Number(row.price),
    shipping_cost: Number.isFinite(shipping) ? shipping : null,
    slug: row.slug || "",
    condition: row.condition || "",
    category: row.category || "",
    quantity: Number.isFinite(quantity) ? quantity : null,
    status: row.status || "active",
    image_url: row.image_url || row.imageUrl || "",
    created_at: row.created_at || row.createdAt || null,
    card_details: cardDetails,
    vaultCardId: row.vaultCardId || row.vault_card_id || null,
  };
}

function isNewItem(item, now) {
  if (metaCondition(item.condition) === "new") return true;
  const created = Date.parse(item.created_at);
  return Number.isFinite(created) && created <= now && now - created <= NEW_WINDOW_MS;
}

function normalizeFilter(input) {
  const filter = input && typeof input === "object" ? input : {};
  const out = {
    all: filter.all === true,
    category: String(filter.category || "").trim().slice(0, 80),
    onlyNew: filter.onlyNew === true,
    neverAdvertised: filter.neverAdvertised === true,
    minPrice: null,
    maxPrice: null,
  };
  for (const key of ["minPrice", "maxPrice"]) {
    if (filter[key] == null || filter[key] === "") continue;
    const value = Number(filter[key]);
    if (!Number.isFinite(value) || value < 0) inputError(`${key} must be a price of 0 or more`);
    out[key] = value;
  }
  if (out.minPrice != null && out.maxPrice != null && out.minPrice > out.maxPrice) inputError("minPrice cannot be above maxPrice");
  return out;
}

function normalizeLimits(input) {
  const out = { ...DEFAULT_LIMITS };
  if (input == null) return out;
  if (typeof input !== "object") inputError("limits must be tiktok, reels, and shorts counts");
  for (const platform of PLATFORMS) {
    if (input[platform] == null || input[platform] === "") continue;
    const value = Number(input[platform]);
    if (!Number.isInteger(value) || value < 0 || value > MAX_DAILY) {
      inputError(`${platform} daily limit must be a whole number from 0 to ${MAX_DAILY}`);
    }
    out[platform] = value;
  }
  return out;
}

function normalizeDays(days) {
  if (days == null || days === "") return DEFAULT_DAYS;
  const value = Number(days);
  if (!Number.isInteger(value) || value < 1 || value > MAX_DAYS) inputError(`days must be a whole number from 1 to ${MAX_DAYS}`);
  return value;
}

function selectItems(rows, filter, { now, advertisedSkus }) {
  const advertised = advertisedSkus instanceof Set ? advertisedSkus : new Set(advertisedSkus || []);
  const chosen = [];
  for (const row of rows || []) {
    const item = normalizeItem(row);
    if (!item.sku || !(item.price > 0)) continue;
    if (String(item.status || "active") !== "active") continue;
    if (item.quantity != null && item.quantity <= 0) continue;
    if (!filter.all) {
      if (filter.category && !String(item.category || "").toLowerCase().includes(filter.category.toLowerCase())) continue;
      if (filter.onlyNew && !isNewItem(item, now)) continue;
      if (filter.minPrice != null && item.price < filter.minPrice) continue;
      if (filter.maxPrice != null && item.price > filter.maxPrice) continue;
      if (filter.neverAdvertised && advertised.has(item.sku)) continue;
    }
    chosen.push(item);
  }
  return chosen;
}

function productLink(item, storeUrl) {
  const origin = String(storeUrl || DEFAULT_STORE_URL).replace(/\/$/, "");
  return item.slug ? `${origin}/product/${encodeURIComponent(item.slug)}` : origin;
}

function buildCaptions(item, storeUrl) {
  const title = factualText(item.title);
  if (!title.text) return { ok: false, error: "The title has no usable facts after the banned-claims check" };
  if (!(item.price > 0)) return { ok: false, error: "No price on the listing" };
  const description = factualText(plainDescription(item.description));
  const condition = factualText(item.condition);
  const category = factualText(item.category);
  const link = productLink(item, storeUrl);
  const base = itemPostCaption({
    title: title.text,
    price: item.price,
    shipping_cost: item.shipping_cost,
    slug: item.slug,
  }, storeUrl);
  const extras = [];
  if (condition.text) extras.push(`Condition: ${condition.text}`);
  if (category.text) extras.push(`Category: ${category.text}`);
  if (Number.isInteger(item.quantity) && item.quantity > 0) extras.push(`Quantity: ${item.quantity}`);
  if (description.text) extras.push(description.text);
  const full = [base, ...extras].join("\n\n");
  if (!complianceCheck(full).ok) return { ok: false, error: "Caption still contained a banned claim" };

  const ship = Number(item.shipping_cost);
  const priceLine = Number.isFinite(ship) && ship > 0
    ? `$${item.price.toFixed(2)} + $${ship.toFixed(2)} shipping`
    : `$${item.price.toFixed(2)}`;
  const bodies = {
    tiktok: [title.text, priceLine, link].join("\n"),
    reels: full,
    shorts: full,
  };
  const variants = {};
  for (const preset of PLATFORMS) {
    const packed = captionPack(
      { id: item.sku, title: title.text, price: item.price.toFixed(2), url: link },
      { scenes: [{ text: title.text }] },
      preset,
    );
    const hashtags = (packed.hashtags || []).filter((tag) => complianceCheck(tag).ok);
    let caption = clip(`${bodies[preset]}\n\n${hashtags.join(" ")}`.trim(), CAPTION_MAX[preset]);
    if (!complianceCheck(caption).ok) caption = clip(bodies[preset], CAPTION_MAX[preset]);
    if (!complianceCheck(caption).ok) return { ok: false, error: "Caption still contained a banned claim" };
    variants[preset] = {
      caption,
      hashtags,
      coverText: packed.coverText,
      title: clip(title.text, preset === "shorts" ? 100 : 150),
    };
  }
  const facts = ["title", "price", "link"];
  if (Number.isFinite(ship) && ship > 0) facts.push("shipping");
  if (condition.text) facts.push("condition");
  if (category.text) facts.push("category");
  if (Number.isInteger(item.quantity) && item.quantity > 0) facts.push("quantity");
  if (description.text) facts.push("description");
  return {
    ok: true,
    variants,
    stripped: [...title.stripped, ...description.stripped, ...condition.stripped],
    facts,
  };
}

function yearFromTitle(title) {
  const years = String(title || "").match(/\b(?:19|20)\d{2}\b/g) || [];
  const unique = [...new Set(years)];
  return unique.length === 1 ? unique[0] : null;
}

function cardReelFacts(item) {
  const details = item.card_details && typeof item.card_details === "object" && !Array.isArray(item.card_details)
    ? item.card_details
    : null;
  const looksLikeCard = Boolean(details) || Boolean(item.vaultCardId) || /\b(trading cards?|tcg)\b/i.test(item.category || "");
  if (!looksLikeCard) return { attempted: false, ok: false, missing: [] };
  const year = (details && details.year) ? String(details.year) : yearFromTitle(item.title);
  const cardNumber = details && (details.card_number || details.cardNumber);
  let props;
  try {
    props = buildCardShowcaseProps({
      fields: {
        name: item.title,
        set: (details && details.set) || "",
        year: year || "",
        cardNumber: cardNumber ? String(cardNumber) : "",
      },
      price: item.price > 0 ? item.price : null,
    });
  } catch {
    return { attempted: true, ok: false, missing: ["card facts"] };
  }
  const missing = getMissingCardShowcaseFacts(props);
  if (!/^https:\/\//i.test(item.image_url || "")) missing.push("photo");
  return { attempted: true, ok: missing.length === 0, missing };
}

function planCreative(item, { pipelineAvailable }) {
  const photo = /^https:\/\//i.test(String(item.image_url || "").trim()) ? String(item.image_url).trim() : null;
  const request = buildMakeRequest({
    sku: item.sku,
    slug: item.slug,
    title: item.title,
    description: item.description,
    price: item.price,
    image_url: item.image_url,
  });
  const card = cardReelFacts(item);
  if (pipelineAvailable && request.ok) {
    return {
      kind: "commercial",
      maker: "commercialMaker",
      fileName: request.fileName,
      ready: false,
      imageUrl: photo,
      reason: "The commercial maker is on this computer.",
      fallback: photo ? { kind: "photo", reason: "If the commercial file is not made yet, nothing is posted. The listing photo stays available for Reels." } : null,
    };
  }
  if (!pipelineAvailable && card.ok) {
    return {
      kind: "reel",
      maker: "cardShowcaseReel",
      fileName: null,
      ready: false,
      imageUrl: photo,
      vaultCardId: item.vaultCardId || null,
      reason: "The commercial maker is not on this computer. This card has a name, set, year, and number, so the card reel is the creative.",
      fallback: photo ? { kind: "photo", reason: "Until the reel file exists, a live Reels post uses the listing photo. TikTok waits for the video." } : null,
    };
  }
  if (photo) {
    let reason = "Using the listing photo.";
    if (pipelineAvailable && !request.ok) reason = `${request.error} Using the listing photo.`;
    else if (card.attempted && !card.ok) reason = `Card reel needs ${card.missing.join(", ")}. Using the listing photo.`;
    else if (!pipelineAvailable) reason = "The commercial maker is not on this computer, and this is not a renderable card. Using the listing photo.";
    return { kind: "photo", maker: "photo", fileName: null, ready: true, imageUrl: photo, reason, fallback: null };
  }
  return {
    kind: "none",
    maker: null,
    fileName: null,
    ready: false,
    imageUrl: null,
    reason: request.error || "No public photo and no video can be made from this listing.",
    fallback: null,
  };
}

function dayString(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

function addDays(day, count) {
  const date = new Date(`${day}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + count);
  return date.toISOString().slice(0, 10);
}

function compareItems(a, b, counts, platform) {
  const left = counts[a.sku][platform];
  const right = counts[b.sku][platform];
  if (left !== right) return left - right;
  if (a.isNew !== b.isNew) return a.isNew ? -1 : 1;
  if (a.price !== b.price) return b.price - a.price;
  if (a.sku < b.sku) return -1;
  if (a.sku > b.sku) return 1;
  return 0;
}

function scheduleQueue({ items, limits, days, startDay, history }) {
  const counts = {};
  for (const item of items) {
    const prior = (history && history[item.sku]) || {};
    counts[item.sku] = {};
    for (const platform of PLATFORMS) counts[item.sku][platform] = Number(prior[platform]) || 0;
  }
  const slots = [];
  for (let offset = 0; offset < days; offset++) {
    const day = addDays(startDay, offset);
    for (const platform of PLATFORMS) {
      const limit = limits[platform];
      if (!limit) continue;
      const ranked = items.slice().sort((a, b) => compareItems(a, b, counts, platform));
      let taken = 0;
      for (const item of ranked) {
        if (taken >= limit) break;
        slots.push({
          id: `${day}:${platform}:${item.sku}`,
          day,
          platform,
          sku: item.sku,
          status: "planned",
          creativeKind: item.creative.kind,
        });
        counts[item.sku][platform] += 1;
        taken += 1;
      }
    }
  }
  return slots;
}

function campaignName(filter) {
  const open = !filter.category && !filter.onlyNew && !filter.neverAdvertised && filter.minPrice == null && filter.maxPrice == null;
  if (filter.all || open) return "Whole inventory";
  const bits = [];
  if (filter.category) bits.push(filter.category);
  if (filter.onlyNew) bits.push("new");
  if (filter.minPrice != null || filter.maxPrice != null) {
    bits.push(`$${filter.minPrice ?? 0}–$${filter.maxPrice ?? "up"}`);
  }
  if (filter.neverAdvertised) bits.push("never advertised");
  return bits.join(" · ");
}

function historyFromPosted(posted) {
  const history = posted && typeof posted === "object" ? posted : {};
  const advertisedSkus = new Set(Object.keys(history));
  return { history, advertisedSkus };
}

/**
 * @param {object[]} rows inventory rows
 * @param {{ filter?: object, limits?: object, days?: number, startDay?: string, now?: number,
 *           storeUrl?: string, pipelineAvailable?: boolean, posted?: object, id?: string }} [options]
 */
function buildCampaign(rows, options = {}) {
  const now = Number.isFinite(options.now) ? options.now : Date.now();
  const filter = normalizeFilter(options.filter);
  const limits = normalizeLimits(options.limits);
  const days = normalizeDays(options.days);
  const startDay = /^\d{4}-\d{2}-\d{2}$/.test(options.startDay || "") ? options.startDay : dayString(now);
  const storeUrl = options.storeUrl || DEFAULT_STORE_URL;
  const pipelineAvailable = options.pipelineAvailable === true;
  const { history, advertisedSkus } = historyFromPosted(options.posted);
  const selected = selectItems(rows, filter, { now, advertisedSkus });
  const built = [];
  const skipped = [];
  for (const item of selected) {
    const captions = buildCaptions(item, storeUrl);
    if (!captions.ok) {
      skipped.push({ sku: item.sku, why: captions.error });
      continue;
    }
    const creative = planCreative(item, { pipelineAvailable });
    built.push({
      sku: item.sku,
      title: factualText(item.title).text || item.title,
      price: item.price,
      slug: item.slug,
      imageUrl: creative.imageUrl,
      descriptionPlain: plainDescription(item.description),
      isNew: isNewItem(item, now),
      captions: captions.variants,
      facts: captions.facts,
      stripped: captions.stripped,
      creative,
    });
  }
  const queue = scheduleQueue({ items: built, limits, days, startDay, history });
  const scheduled = new Set(queue.map((slot) => slot.sku));
  const items = {};
  const byCreative = { commercial: 0, reel: 0, photo: 0, none: 0 };
  for (const item of built) {
    if (!scheduled.has(item.sku)) continue;
    items[item.sku] = item;
    byCreative[item.creative.kind] = (byCreative[item.creative.kind] || 0) + 1;
  }
  const byPlatform = { tiktok: 0, reels: 0, shorts: 0 };
  for (const slot of queue) byPlatform[slot.platform] += 1;
  return {
    id: options.id || `cmp_${crypto.randomBytes(8).toString("hex")}`,
    createdAt: new Date(now).toISOString(),
    name: campaignName(filter),
    status: "preview",
    filter,
    limits,
    days,
    startDay,
    pipelineAvailable,
    summary: {
      considered: (rows || []).length,
      selected: selected.length,
      scheduledItems: scheduled.size,
      waiting: built.length - scheduled.size,
      skipped: skipped.length,
      slots: queue.length,
      byCreative,
      byPlatform,
    },
    skipped: skipped.slice(0, 50),
    items,
    queue,
  };
}

function refreshStatus(campaign) {
  const statuses = campaign.queue.map((slot) => slot.status);
  if (statuses.length && statuses.every((status) => status === "posted")) campaign.status = "posted";
  else if (statuses.some((status) => status === "posted")) campaign.status = "in progress";
  else if (statuses.some((status) => status === "approved")) campaign.status = "approved";
  else campaign.status = "preview";
}

function matchingSlots(campaign, { day, slotIds }) {
  const ids = new Set(Array.isArray(slotIds) ? slotIds.map(String) : []);
  if (!ids.size && !day) inputError("Choose a day or a batch of posts");
  return campaign.queue.filter((slot) => (ids.size ? ids.has(slot.id) : slot.day === day));
}

function approveBatch(campaign, selector) {
  const slots = matchingSlots(campaign, selector);
  let approved = 0;
  for (const slot of slots) {
    if (slot.status === "planned") {
      slot.status = "approved";
      approved += 1;
    }
  }
  if (!approved) return { ok: false, error: "Nothing in that batch is waiting for approval" };
  refreshStatus(campaign);
  return { ok: true, approved };
}

function publicHttps(value) {
  try {
    const url = new URL(String(value || ""));
    return url.protocol === "https:" && url.hostname.includes(".");
  } catch {
    return false;
  }
}

function videoReady(item, deps) {
  const creative = item.creative || {};
  if (creative.kind !== "commercial" || !creative.fileName) return false;
  if (creative.ready) return true;
  return typeof deps.commercialReady === "function" && deps.commercialReady(creative.fileName) === true;
}

async function deliverSlot(slot, item, { live, confirm, deps }) {
  const caption = item.captions[slot.platform].caption;
  const creative = item.creative || { kind: "none", reason: "No creative" };
  if (slot.platform === "shorts") {
    return { sku: slot.sku, platform: slot.platform, posted: false, dryRun: !live, note: SHORTS_NOTE };
  }

  let videoUrl = null;
  if (videoReady(item, deps) && typeof deps.resolveVideoAddress === "function") {
    const resolved = await deps.resolveVideoAddress({ commercial: creative.fileName }, {
      live,
      upload: deps.upload,
      env: deps.env,
    });
    if (resolved && resolved.ok && publicHttps(resolved.videoUrl)) videoUrl = resolved.videoUrl;
    else if (live && slot.platform === "tiktok") {
      return { sku: slot.sku, platform: slot.platform, posted: false, error: (resolved && resolved.error) || "The video has no public address", note: "Nothing was posted." };
    }
  }

  const photoUrl = publicHttps(creative.imageUrl) ? creative.imageUrl : null;
  let mode = null;
  let note = "";
  if (videoUrl) mode = "video";
  else if (slot.platform === "reels" && photoUrl && (creative.kind === "photo" || creative.kind === "reel")) {
    mode = "photo";
    if (creative.kind === "reel") note = creative.fallback ? creative.fallback.reason : creative.reason;
  }

  if (!mode) {
    const waiting = creative.kind === "commercial"
      ? "The commercial file is not made yet. Nothing was posted."
      : creative.fallback
        ? `${creative.fallback.reason} Nothing was posted.`
        : `${creative.reason} Nothing was posted.`;
    return { sku: slot.sku, platform: slot.platform, posted: false, dryRun: !live, note: waiting };
  }

  if (!live) {
    return {
      sku: slot.sku,
      platform: slot.platform,
      posted: false,
      dryRun: true,
      note: `Preview only. Nothing was posted.${note ? ` ${note}` : ""}`,
    };
  }

  const opts = {
    live: true,
    confirm,
    env: deps.env,
    fetchImpl: deps.fetchImpl,
    tiktokAccessToken: deps.tiktokAccessToken,
  };
  const result = mode === "photo"
    ? await deps.postPhotoByUrl("instagram", { imageUrl: photoUrl, caption }, opts)
    : await deps.postVideoByUrl(slot.platform === "tiktok" ? "tiktok" : "instagram", {
      videoUrl,
      caption,
      ...(slot.platform === "tiktok" ? { tiktok: deps.tiktok || {} } : {}),
    }, opts);
  const posted = Boolean(result && result.success === true && result.dryRun !== true);
  return {
    sku: slot.sku,
    platform: slot.platform,
    posted,
    dryRun: Boolean(result && result.dryRun),
    note: [note, result && result.note].filter(Boolean).join(" "),
    error: posted ? undefined : (result && result.error) || "Not posted",
  };
}

/**
 * Preview is the default. Live posting runs only when confirm is PUBLISH_LIVE
 * and the slots were approved. Posters are not called on a preview.
 */
async function runBatch(campaign, selector, deps = {}) {
  const confirm = selector.confirm;
  const live = confirm === PUBLISH_CONFIRM;
  let slots = matchingSlots(campaign, selector);
  if (live) {
    const approved = slots.filter((slot) => slot.status === "approved");
    if (!approved.length) {
      const alreadyPosted = slots.length > 0 && slots.every((slot) => slot.status === "posted");
      return {
        ok: false,
        live: true,
        posted: 0,
        error: alreadyPosted ? "That batch is already posted. Nothing was posted." : "Approve this batch first. Nothing was posted.",
        results: [],
      };
    }
    slots = approved;
  } else {
    slots = slots.filter((slot) => slot.status === "planned" || slot.status === "approved");
  }
  const results = [];
  for (const slot of slots) {
    const item = campaign.items[slot.sku];
    if (!item) {
      results.push({ sku: slot.sku, platform: slot.platform, posted: false, error: "Item is no longer in this campaign" });
      continue;
    }
    let outcome;
    try {
      outcome = await deliverSlot(slot, item, { live, confirm, deps });
    } catch (err) {
      outcome = { sku: slot.sku, platform: slot.platform, posted: false, error: "This post could not be sent", note: "Nothing was posted." };
      console.error("[campaign]", slot.platform, err.message);
    }
    if (live && outcome.posted) {
      slot.status = "posted";
      slot.postedAt = new Date().toISOString();
    }
    slot.lastResult = {
      posted: outcome.posted,
      dryRun: Boolean(outcome.dryRun),
      note: outcome.note || "",
      error: outcome.error || "",
    };
    results.push(outcome);
  }
  refreshStatus(campaign);
  const posted = results.filter((result) => result.posted).length;
  return { ok: true, live, posted, results };
}

async function prepareCreative(campaign, sku, deps = {}) {
  const item = campaign.items && campaign.items[sku];
  if (!item) return { ok: false, error: "That item is not in this campaign", posted: false };
  if (item.creative.kind !== "commercial") {
    return { ok: true, posted: false, note: item.creative.reason };
  }
  if (typeof deps.makeCommercial !== "function") {
    return { ok: false, error: "The commercial maker is not on this computer", posted: false };
  }
  const made = await deps.makeCommercial({
    sku: item.sku,
    slug: item.slug,
    title: item.title,
    description: item.descriptionPlain || "",
    price: item.price,
    image_url: item.imageUrl,
  });
  if (!made || !made.ok) return { ok: false, error: (made && made.error) || "The commercial could not be made", posted: false };
  item.creative.fileName = made.name;
  item.creative.ready = true;
  return { ok: true, posted: false, name: made.name };
}

function commercialPipelineAvailable(options = {}) {
  if (typeof options.pipelineAvailable === "boolean") return options.pipelineAvailable;
  const fsImpl = options.fs || require("fs");
  const path = require("path");
  const dir = options.pipelineDir || process.env.VIDEO_PIPELINE_DIR || "C:\\Users\\jjard\\claude\\video-bot-pipeline";
  try {
    return fsImpl.existsSync(path.join(dir, "make_commercial.py")) === true;
  } catch {
    return false;
  }
}

module.exports = {
  PLATFORMS,
  DEFAULT_LIMITS,
  PUBLISH_CONFIRM,
  SHORTS_NOTE,
  normalizeItem,
  isNewItem,
  selectItems,
  buildCaptions,
  planCreative,
  buildCampaign,
  approveBatch,
  runBatch,
  prepareCreative,
  commercialPipelineAvailable,
  historyFromPosted,
};

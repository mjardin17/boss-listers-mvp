"use strict";
// lib/videoTracking.js
// Per-video short tracked links and click counting for CHANNEL GROWTH.
// Each video draft gets a short tracked link (/api/v/<code>) that redirects to
// the item's real listing with utm_source=<channel>, utm_medium=video,
// utm_campaign=<draftId>, and ref=<code>.
// Reuses itemProductUrl from lib/socialMediaPosters.js when an item has a slug/sku
// but no explicit storeUrl. Never invents fake listing URLs.

const crypto = require("node:crypto");
const path = require("node:path");
const fs = require("fs-extra");
const { itemProductUrl } = require("./socialMediaPosters");

const DEFAULT_APP_URL = "https://jardinsoutpost.pages.dev";

function getLinksFilePath() {
  const dataDir = process.env.DATA_DIR || path.join(process.cwd(), "data");
  return path.join(dataDir, "videoLinks.json");
}

function clone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function isHttpUrl(value) {
  try {
    const parsed = new URL(String(value || "").trim());
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

function cleanChannelSource(channelName) {
  const raw = String(channelName || "video").trim();
  const cleaned = raw.replace(/\s+/g, " ").slice(0, 60);
  return cleaned || "video";
}

function makeLinkCode(draftId) {
  const hash = crypto
    .createHash("sha256")
    .update(String(draftId || crypto.randomUUID()))
    .digest("hex")
    .slice(0, 10);
  return `v_${hash}`;
}

/**
 * Resolve the item's real listing URL.
 * Prefers explicit storeUrl / listingUrl / listing_url / ebayUrl.
 * Falls back to itemProductUrl from lib/socialMediaPosters.js only when the
 * item has a real slug or sku. Returns null if no real listing destination exists.
 */
function resolveListingUrl(item, { storeUrl } = {}) {
  if (!item || typeof item !== "object") return null;
  const direct = [item.storeUrl, item.listingUrl, item.listing_url, item.ebayUrl, item.url]
    .map((v) => String(v || "").trim())
    .find((v) => isHttpUrl(v));
  if (direct) return direct;
  if (item.slug || item.sku) {
    const built = itemProductUrl(item, storeUrl || process.env.STORE_URL || DEFAULT_APP_URL);
    if (isHttpUrl(built)) return built;
  }
  return null;
}

/**
 * Append video UTM parameters and short ref to a real listing URL.
 */
function buildTrackedListingUrl({ targetUrl, channelName, draftId, ref }) {
  if (!isHttpUrl(targetUrl)) return null;
  const u = new URL(targetUrl);
  const source = cleanChannelSource(channelName);
  const campaign = String(draftId || "").trim().slice(0, 80);
  u.searchParams.set("utm_source", source);
  u.searchParams.set("utm_medium", "video");
  if (campaign) u.searchParams.set("utm_campaign", campaign);
  if (ref) u.searchParams.set("ref", String(ref).slice(0, 40));
  return u.toString();
}

function buildShortUrl(code, env = process.env) {
  const base = String(env.APP_URL || env.NEXT_PUBLIC_APP_URL || DEFAULT_APP_URL).replace(/\/+$/, "");
  return `${base}/api/v/${encodeURIComponent(code)}`;
}

/**
 * Plain pinned-comment text containing the video's short tracked link.
 */
function buildPinnedComment({ title, shortUrl, itemCount = 1 }) {
  const safeTitle = String(title || "this item").trim().slice(0, 80);
  const extra = itemCount > 1 ? ` (+ ${itemCount - 1} more)` : "";
  if (shortUrl) {
    return `Grab ${safeTitle}${extra} right here while it's still available: ${shortUrl}`;
  }
  return `${safeTitle}${extra} — check the channel store for current availability.`;
}

async function readStore() {
  const filePath = getLinksFilePath();
  await fs.ensureDir(path.dirname(filePath));
  try {
    const data = await fs.readJson(filePath);
    if (data && typeof data === "object" && data.links && typeof data.links === "object") {
      return data;
    }
  } catch {
    // start fresh
  }
  return { links: {} };
}

async function writeStore(store) {
  const filePath = getLinksFilePath();
  await fs.ensureDir(path.dirname(filePath));
  await fs.writeJson(filePath, store, { spaces: 2 });
}

/**
 * Create and persist a per-video tracked link for a draft.
 * Returns the trackedLink metadata object (or null if no item has a real listing URL).
 */
async function registerVideoLink({
  draftId,
  channelName,
  items = [],
  tenantId = null,
  storeUrl,
  env = process.env,
  linkSeed = null,
}) {
  if (!draftId) throw new Error("draftId is required to register a video link.");
  const firstItem = Array.isArray(items) && items.length ? items[0] : null;
  const targetUrl = resolveListingUrl(firstItem, { storeUrl });
  const source = cleanChannelSource(channelName);
  // linkSeed lets one draft hold several distinct tracked links (stock
  // commercial roundups: one tracked link per item). The UTM campaign stays
  // the draft id, so sale attribution still matches the draft exactly.
  const code = makeLinkCode(linkSeed || draftId);
  const ref = code;
  const utm = {
    source,
    medium: "video",
    campaign: String(draftId),
  };

  if (!targetUrl) {
    return null;
  }

  const trackedUrl = buildTrackedListingUrl({
    targetUrl,
    channelName: source,
    draftId,
    ref,
  });
  const shortUrl = buildShortUrl(code, env);
  const now = new Date().toISOString();

  const entry = {
    code,
    ref,
    draftId: String(draftId),
    tenantId: tenantId || null,
    channelName: source,
    itemIds: items.map((it) => it?.id).filter(Boolean),
    itemSkus: items.map((it) => it?.sku).filter(Boolean),
    targetUrl,
    trackedUrl,
    shortUrl,
    utm,
    clicks: 0,
    lastClickedAt: null,
    createdAt: now,
  };

  const store = await readStore();
  store.links[code] = entry;
  await writeStore(store);
  return clone(entry);
}

async function getVideoLink(code) {
  const clean = String(code || "").trim();
  if (!/^[a-zA-Z0-9_-]{4,40}$/.test(clean)) return null;
  const store = await readStore();
  return store.links[clean] ? clone(store.links[clean]) : null;
}

async function getVideoLinkByDraftId(draftId) {
  const store = await readStore();
  const match = Object.values(store.links).find((l) => l && l.draftId === String(draftId));
  return match ? clone(match) : null;
}

async function listVideoLinks({ tenantId } = {}) {
  const store = await readStore();
  const entries = Object.values(store.links).filter((l) => l && (!tenantId || l.tenantId === tenantId));
  return entries.map(clone);
}

async function recordVideoLinkClick(code) {
  const clean = String(code || "").trim();
  if (!/^[a-zA-Z0-9_-]{4,40}$/.test(clean)) return null;
  const store = await readStore();
  const entry = store.links[clean];
  if (!entry) return null;
  entry.clicks = Number(entry.clicks || 0) + 1;
  entry.lastClickedAt = new Date().toISOString();
  await writeStore(store);
  return clone(entry);
}

module.exports = {
  DEFAULT_APP_URL,
  isHttpUrl,
  cleanChannelSource,
  makeLinkCode,
  resolveListingUrl,
  buildTrackedListingUrl,
  buildShortUrl,
  buildPinnedComment,
  registerVideoLink,
  getVideoLink,
  getVideoLinkByDraftId,
  listVideoLinks,
  recordVideoLinkClick,
};

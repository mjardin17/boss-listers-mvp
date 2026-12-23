"use strict";
// lib/connectionProof.js
// Read-only server-side loader for:
// 1. "Last real post or listing" proof per site (date + link to actual post/listing)
// 2. Non-secret token expiry timestamps (3-day early warning for logins with fixed end dates)
// Never returns or logs any token, secret, or buyer PII, and never surfaces Charizard 4/130.

const { rest } = require("./supabaseRest");

const EXPIRY_WARNING_MS = 3 * 24 * 60 * 60 * 1000;
const CHARIZARD_RE = /base\s*set\s*2.*charizard|charizard.*4\/130|card-4-130/i;

function safeHttps(value) {
  try {
    const parsed = new URL(String(value || "").trim());
    if (parsed.protocol !== "https:" || parsed.username || parsed.password) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

function isBlockedTitle(text) {
  return CHARIZARD_RE.test(String(text || ""));
}

function normalizeSiteKey(raw, { preferSocial = false } = {}) {
  const value = String(raw || "").trim().toLowerCase();
  if (!value) return null;
  if (value === "x") return "social-twitter";
  if (["tiktok", "twitter", "youtube", "threads", "linkedin"].includes(value)) {
    return `social-${value}`;
  }
  if (["instagram", "facebook"].includes(value)) {
    return preferSocial ? `social-${value}` : value;
  }
  if (value === "pinterest" || value === "social-pinterest") return "pinterest";
  if (value.startsWith("social-")) return value;
  return value;
}

function defaultListingUrl(marketplace, listingId) {
  const id = String(listingId || "").trim();
  if (!id) return null;
  if (marketplace === "ebay" && /^\d{6,20}$/.test(id)) return `https://www.ebay.com/itm/${id}`;
  if (marketplace === "pinterest" && /^\d{4,30}$/.test(id)) return `https://www.pinterest.com/pin/${id}/`;
  return null;
}

function recordIfNewer(map, key, candidate) {
  if (!key || !candidate || !candidate.postedAt) return;
  const ts = Date.parse(candidate.postedAt);
  if (!Number.isFinite(ts)) return;
  const existing = map[key];
  if (!existing || ts > Date.parse(existing.postedAt)) {
    map[key] = {
      postedAt: new Date(ts).toISOString(),
      url: safeHttps(candidate.url) || null,
      title: candidate.title ? String(candidate.title).slice(0, 120) : null,
      kind: candidate.kind === "post" ? "post" : "listing",
    };
  }
}

/**
 * Pure aggregator so tests can exercise proof extraction without a database.
 */
function buildLastPostProof({
  marketplaceListings = [],
  whatnotLinks = [],
  itemFollowers = [],
  promotionRuns = [],
} = {}) {
  const proof = {};

  for (const row of Array.isArray(marketplaceListings) ? marketplaceListings : []) {
    if (!row || !["active", "posted"].includes(String(row.status || "").toLowerCase())) continue;
    const title = row.title || row.products?.title || null;
    if (isBlockedTitle(title) || isBlockedTitle(row.sku)) continue;
    const market = String(row.marketplace || "").trim().toLowerCase();
    const key = normalizeSiteKey(market, { preferSocial: false });
    const postedAt = row.posted_at || row.updated_at || row.created_at || null;
    const url = safeHttps(row.listing_url) || defaultListingUrl(market, row.listing_id);
    if (!postedAt) continue;
    recordIfNewer(proof, key, { postedAt, url, title, kind: "listing" });
    if (market === "instagram") {
      recordIfNewer(proof, "social-instagram", { postedAt, url, title, kind: "post" });
    }
    if (market === "facebook") {
      recordIfNewer(proof, "social-facebook", { postedAt, url, title, kind: "post" });
    }
  }

  for (const row of Array.isArray(whatnotLinks) ? whatnotLinks : []) {
    if (!row) continue;
    if (isBlockedTitle(row.title) || isBlockedTitle(row.sku)) continue;
    const postedAt = row.updated_at || row.created_at || null;
    const url = safeHttps(row.listing_url || row.whatnot_url);
    if (!postedAt) continue;
    recordIfNewer(proof, "whatnot", { postedAt, url, title: row.title || row.sku || null, kind: "listing" });
  }

  for (const item of Array.isArray(itemFollowers) ? itemFollowers : []) {
    if (!item) continue;
    const itemTitle = item.title || item.products?.title || item.sku || null;
    if (isBlockedTitle(itemTitle) || isBlockedTitle(item.sku)) continue;
    const steps = Array.isArray(item.steps) ? item.steps : [];
    for (const step of steps) {
      if (!step || typeof step.key !== "string" || !step.key.startsWith("social:")) continue;
      if (!["done", "posted", "ok", "live"].includes(String(step.status || "").toLowerCase())) continue;
      const platform = step.key.slice("social:".length).trim().toLowerCase();
      const key = normalizeSiteKey(platform, { preferSocial: true });
      const postedAt = step.updatedAt || step.postedAt || item.updated_at || null;
      const url = safeHttps(step.url);
      if (!postedAt) continue;
      recordIfNewer(proof, key, { postedAt, url, title: itemTitle, kind: "post" });
    }
  }

  for (const run of Array.isArray(promotionRuns) ? promotionRuns : []) {
    if (!run || String(run.status || "").toLowerCase() !== "completed") continue;
    if (isBlockedTitle(run.sku) || isBlockedTitle(run.title)) continue;
    const postedAt = run.updated_at || run.created_at || null;
    const results = run.results && typeof run.results === "object" ? run.results : {};
    for (const [platform, entry] of Object.entries(results)) {
      if (!entry || entry.success !== true) continue;
      const key = normalizeSiteKey(platform, { preferSocial: true });
      const url = safeHttps(entry.url || entry.listing_url) || defaultListingUrl(platform, entry.pinId || entry.listingId);
      recordIfNewer(proof, key, { postedAt: entry.timestamp || postedAt, url, title: run.sku || null, kind: "post" });
    }
  }

  return proof;
}

/**
 * Pure helper to build non-secret expiry warnings (3-day window).
 */
function buildTokenExpirySummary({ socialRows = [], pinterestRow = null, now = Date.now() } = {}) {
  const expiry = {};
  for (const row of Array.isArray(socialRows) ? socialRows : []) {
    const platform = String(row?.platform || "").trim().toLowerCase();
    if (!platform || !row.expires_at) continue;
    const ts = Date.parse(row.expires_at);
    if (!Number.isFinite(ts)) continue;
    const key = platform === "pinterest" ? "pinterest" : `social-${platform}`;
    const daysLeft = ts > now ? Math.max(1, Math.ceil((ts - now) / 86400000)) : 0;
    expiry[key] = {
      expiresAt: new Date(ts).toISOString(),
      daysLeft,
      expiringSoon: ts > now && ts <= now + EXPIRY_WARNING_MS,
      expired: ts <= now,
    };
  }
  if (pinterestRow && pinterestRow.expires_at) {
    const ts = Date.parse(pinterestRow.expires_at);
    if (Number.isFinite(ts)) {
      const daysLeft = ts > now ? Math.max(1, Math.ceil((ts - now) / 86400000)) : 0;
      expiry.pinterest = {
        expiresAt: new Date(ts).toISOString(),
        daysLeft,
        expiringSoon: ts > now && ts <= now + EXPIRY_WARNING_MS,
        expired: ts <= now,
      };
    }
  }
  return expiry;
}

/**
 * Reads real post/listing proof and non-secret expiry dates for one workspace.
 * Never throws on optional missing tables; returns safe empty objects instead.
 */
async function loadConnectionProof(tenantId, userId, { env = process.env, restImpl = rest, now = Date.now() } = {}) {
  if (!tenantId || !env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
    return { lastPosts: {}, tokenExpiry: {} };
  }
  const t = encodeURIComponent(String(tenantId));
  const safeGet = async (path) => {
    try {
      const rows = await restImpl(env, "GET", path);
      return Array.isArray(rows) ? rows : [];
    } catch {
      return [];
    }
  };
  const [marketplaceListings, whatnotLinks, itemFollowers, promotionRuns, socialRows, pinterestRows] = await Promise.all([
    safeGet(`/marketplace_listings?tenant_id=eq.${t}&status=in.(active,posted)&select=marketplace,status,listing_id,listing_url,posted_at,created_at,updated_at&order=posted_at.desc.nullslast,created_at.desc&limit=500`),
    safeGet(`/whatnot_product_links?tenant_id=eq.${t}&select=sku,updated_at,created_at&order=updated_at.desc&limit=50`),
    safeGet(`/item_followers?tenant_id=eq.${t}&select=sku,title,steps,updated_at&order=updated_at.desc&limit=200`),
    safeGet(`/store_promotion_runs?tenant_id=eq.${t}&status=eq.completed&select=sku,status,results,created_at&order=created_at.desc&limit=100`),
    userId
      ? safeGet(`/social_media_credentials?user_id=eq.${encodeURIComponent(String(userId))}&select=platform,expires_at`)
      : Promise.resolve([]),
    safeGet(`/pinterest_connections?tenant_id=eq.${t}&select=expires_at&limit=1`),
  ]);
  return {
    lastPosts: buildLastPostProof({ marketplaceListings, whatnotLinks, itemFollowers, promotionRuns }),
    tokenExpiry: buildTokenExpirySummary({ socialRows, pinterestRow: pinterestRows[0] || null, now }),
  };
}

module.exports = {
  EXPIRY_WARNING_MS,
  safeHttps,
  buildLastPostProof,
  buildTokenExpirySummary,
  loadConnectionProof,
};

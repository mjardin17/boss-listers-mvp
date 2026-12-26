"use strict";
// lib/newEbayListings.js
// EBAY FIRST steps 1-2. Josh builds listings on eBay itself; the existing
// scheduled inventory sync (lib/inventorySyncService.js runEbayInventorySync)
// already copies every eBay listing into BossListers inventory. This module
// adds the "new since BossListers last saw eBay" memory on top of that sync:
// each first-seen eBay listing is recorded ONCE in new_ebay_listings
// (tenant + sku), shown on /command as "New from eBay", and checked against
// the other connected sites so the carry-over report can say plainly which
// sites got it, which did not, and why.
//
// Everything here is best-effort from the sync's point of view: if the
// migration is not applied yet, recording warns and the sync carries on, so
// detection can never break the inventory sync it rides on. Nothing here
// posts or lists anything anywhere. The Base Set 2 Charizard 4/130 block
// (lib/listingGuards.js) is never recorded.

const { findBlockedListing } = require("./listingGuards");

// Sites this workspace does not use. Shown as "Not used", never flagged broken.
const NOT_USED_SITES = [
  { key: "amazon", label: "Amazon" },
  { key: "etsy", label: "Etsy" },
  { key: "tiktok_shop", label: "TikTok Shop" },
];

// The other sites a new eBay listing could carry over to, in the order the
// report shows them. eBay is the source, so it is not listed here.
const CARRY_SITES = [
  { key: "facebook", label: "Facebook Marketplace" },
  { key: "instagram", label: "Instagram Shop" },
  { key: "shopify", label: "Shopify" },
  { key: "whatnot", label: "Whatnot" },
];

async function defaultRestCall(path, options = {}) {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Supabase not configured");
  const res = await fetch(`${url}/rest/v1${path}`, {
    ...options,
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
      ...(options.headers || {}),
    },
  });
  if (!res.ok) throw new Error(`Supabase ${options.method || "GET"} ${path.split("?")[0]} (HTTP ${res.status})`);
  if (res.status === 204) return null;
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

function productFields(product) {
  const p = product && typeof product === "object" ? product : {};
  return {
    sku: String(p.sku || "").trim() || null,
    title: String(p.title || p.name || "").trim() || null,
    price: p.price != null && Number.isFinite(Number(p.price)) ? Number(p.price) : null,
    imageUrl: p.imageUrl || p.image_url || (Array.isArray(p.imageUrls) ? p.imageUrls[0] : null) || null,
    ebayListingId: p.ebayListingId ? String(p.ebayListingId) : p.ebay_listing_id ? String(p.ebay_listing_id) : null,
  };
}

/**
 * Record a first-seen eBay listing once. SELECT first, INSERT only when the
 * (tenant, sku) row is absent — the same application-level pattern the
 * inventory sync uses for products; the migration's unique index is the
 * backstop. Returns { recorded, alreadySeen, blocked, row }.
 * Never throws for a blocked item; DB errors propagate to the caller, whose
 * sync path treats recording as best-effort.
 */
async function recordNewEbayListing({ tenantId, product, productId = null, restCall = defaultRestCall }) {
  const fields = productFields(product);
  if (!tenantId || !fields.sku) return { recorded: false, alreadySeen: false, blocked: false, row: null };
  if (findBlockedListing(product)) return { recorded: false, alreadySeen: false, blocked: true, row: null };

  const existing = await restCall(
    `/new_ebay_listings?tenant_id=eq.${encodeURIComponent(tenantId)}&sku=eq.${encodeURIComponent(fields.sku)}&select=id&limit=1`,
    { method: "GET" }
  );
  if (Array.isArray(existing) && existing.length > 0) {
    return { recorded: false, alreadySeen: true, blocked: false, row: existing[0] };
  }

  const inserted = await restCall("/new_ebay_listings", {
    method: "POST",
    headers: { Prefer: "return=representation" },
    body: JSON.stringify({
      tenant_id: tenantId,
      product_id: productId || null,
      sku: fields.sku,
      ebay_listing_id: fields.ebayListingId,
      title: fields.title,
      price: fields.price,
      image_url: fields.imageUrl,
      status: "new",
    }),
  });
  const row = Array.isArray(inserted) ? inserted[0] : inserted;
  return { recorded: true, alreadySeen: false, blocked: false, row: row || null };
}

/** Latest first-seen eBay listings for the tenant, newest first. */
async function listNewEbayListings(tenantId, { limit = 25, restCall = defaultRestCall } = {}) {
  if (!tenantId) return [];
  const safeLimit = Math.min(Math.max(Number(limit) || 25, 1), 100);
  const rows = await restCall(
    `/new_ebay_listings?tenant_id=eq.${encodeURIComponent(tenantId)}&select=*&order=first_seen_at.desc&limit=${safeLimit}`,
    { method: "GET" }
  );
  return Array.isArray(rows) ? rows : [];
}

function summarizeCarry(report) {
  const sites = report && Array.isArray(report.sites) ? report.sites : [];
  const got = sites.filter((s) => s.state === "got_it").map((s) => s.label);
  const carried = sites.filter((s) => s.state === "not_carried").map((s) => s.label);
  const missing = sites.filter((s) => s.state === "not_connected").map((s) => s.label);
  const parts = [];
  if (got.length) parts.push(`Already on: ${got.join(", ")}.`);
  if (carried.length) parts.push(`Connected but not carried: ${carried.join(", ")} — nothing copies a new eBay listing there automatically; put it there with Outbound sync or ask Buddy.`);
  if (missing.length) parts.push(`Not connected: ${missing.join(", ")}.`);
  if (!got.length && !carried.length && !missing.length) parts.push("No other site checked yet.");
  parts.push("Amazon, Etsy and TikTok Shop are not used in this workspace.");
  return parts.join(" ");
}

/**
 * Step 2 report: did this new eBay listing reach the other connected sites?
 * Reads this product's marketplace_listings rows (what is actually linked)
 * and the tenant's production connections (what could receive it). Honest
 * states only: got_it / not_carried (connected, no automatic copy exists) /
 * not_connected / not_used. Never throws: a failed read becomes "unknown"
 * with the reason, so the report always renders.
 */
async function assessCarryOver({ tenantId, productId = null, sku = null, restCall = defaultRestCall }) {
  const checkedAt = new Date().toISOString();
  let linked = new Set();
  let connected = new Set();
  let checkError = null;
  try {
    if (productId) {
      const rows = await restCall(
        `/marketplace_listings?product_id=eq.${encodeURIComponent(productId)}&select=marketplace&limit=50`,
        { method: "GET" }
      );
      linked = new Set((rows || []).map((r) => String(r.marketplace || "").toLowerCase()));
    }
  } catch (err) {
    checkError = err;
  }
  try {
    const rows = await restCall(
      `/tenant_marketplace_connections?tenant_id=eq.${encodeURIComponent(tenantId)}&select=marketplace,environment&limit=50`,
      { method: "GET" }
    );
    connected = new Set(
      (rows || []).filter((r) => r.environment === "production").map((r) => String(r.marketplace || "").toLowerCase())
    );
  } catch (err) {
    checkError = checkError || err;
  }

  const sites = CARRY_SITES.map(({ key, label }) => {
    if (linked.has(key)) {
      return { site: key, label, state: "got_it", reason: `Already listed on ${label}.` };
    }
    if (checkError) {
      return { site: key, label, state: "unknown", reason: "Could not check right now. The next sync will check again." };
    }
    if (connected.has(key)) {
      return {
        site: key,
        label,
        state: "not_carried",
        reason: `${label} is connected, but Boss Listers does not copy new eBay listings there automatically. Use Outbound sync on the Stock page (or ask Buddy) to put it there.`,
      };
    }
    return { site: key, label, state: "not_connected", reason: `${label} is not connected. Connect it on the Connections page first.` };
  });
  for (const { key, label } of NOT_USED_SITES) {
    sites.push({ site: key, label, state: "not_used", reason: "Not used in this workspace." });
  }

  const report = { checkedAt, sku: sku || null, sites };
  report.summary = summarizeCarry(report);
  return report;
}

/** Save a carry-over report onto the new listing's row. Best-effort. */
async function saveCarryOverReport({ tenantId, sku, report, restCall = defaultRestCall }) {
  if (!tenantId || !sku || !report) return false;
  try {
    await restCall(
      `/new_ebay_listings?tenant_id=eq.${encodeURIComponent(tenantId)}&sku=eq.${encodeURIComponent(sku)}`,
      { method: "PATCH", body: JSON.stringify({ carry_over: report, updated_at: new Date().toISOString() }) }
    );
    return true;
  } catch (err) {
    console.warn("[new-ebay-listings] carry-over report not saved:", err.message);
    return false;
  }
}

/** Mark the step-3 waiting video draft created for this listing. Best-effort. */
async function markVideoDraftCreated({ tenantId, sku, draftId, restCall = defaultRestCall }) {
  if (!tenantId || !sku || !draftId) return false;
  try {
    await restCall(
      `/new_ebay_listings?tenant_id=eq.${encodeURIComponent(tenantId)}&sku=eq.${encodeURIComponent(sku)}`,
      {
        method: "PATCH",
        body: JSON.stringify({ status: "draft_created", video_draft_id: String(draftId), updated_at: new Date().toISOString() }),
      }
    );
    return true;
  } catch (err) {
    console.warn("[new-ebay-listings] video draft link not saved:", err.message);
    return false;
  }
}

/**
 * EBAY FIRST step 3: for each NEW listing, create ONE waiting video draft
 * through the existing draft builder (lib/videoDraft.js createDraft) from
 * its real eBay photos and price, with a tracked link. A stock commercial
 * is used when Josh has a SAVED style for the item's category
 * (lib/stockStyleSettings.js listStyles, non-ready styles only); otherwise
 * the plain item video. The draft only waits (status "drafting") for his
 * Approve in /video-drafts — nothing posts or sends anywhere from here.
 * Listings without a photo, blocked items, and listings that already have
 * their draft are skipped. Per-item failures are recorded on the item and
 * never break the sync. Deps are injectable for tests.
 */
async function createWaitingVideoDrafts({
  tenantId,
  ownerUserId = null,
  newListings = [],
  restCall = defaultRestCall,
  createDraftFn = null,
  listStylesFn = null,
  detectCategoryFn = null,
}) {
  const createDraft = createDraftFn || require("./videoDraft").createDraft;
  const listStyles = listStylesFn || require("./stockStyleSettings").listStyles;
  const detectCategory = detectCategoryFn || require("./stockCommercials").detectCategory;

  let savedStyles = [];
  try {
    savedStyles = (listStyles(tenantId) || []).filter((s) => s && !s.ready);
  } catch {
    savedStyles = [];
  }

  const results = [];
  for (const item of newListings || []) {
    const sku = String(item.sku || "").trim();
    const summary = { sku: sku || null, created: false, skipped: null, draftId: null, kind: null };
    results.push(summary);
    if (!sku) { summary.skipped = "no_sku"; continue; }
    if (findBlockedListing(item)) { summary.skipped = "blocked"; continue; }
    if (!item.imageUrl && !item.image_url) { summary.skipped = "no_photo"; continue; }
    try {
      const existing = await restCall(
        `/new_ebay_listings?tenant_id=eq.${encodeURIComponent(tenantId)}&sku=eq.${encodeURIComponent(sku)}&select=video_draft_id&limit=1`,
        { method: "GET" }
      );
      if (Array.isArray(existing) && existing[0]?.video_draft_id) {
        summary.skipped = "draft_already_created";
        summary.draftId = existing[0].video_draft_id;
        continue;
      }
    } catch {
      // A missing table must not stop the draft; the mark step below is best-effort too.
    }

    const category = detectCategory({ title: item.title || "", category: item.category || undefined });
    const style = savedStyles.find((s) => s.category === category) || null;
    const draftItem = {
      id: item.productId || sku,
      sku,
      title: item.title || "eBay listing",
      description: item.description || "",
      condition: item.condition || null,
      priceMedian: item.price != null ? Number(item.price) : null,
      priceSource: "ebay-listing",
      imageUrl: item.imageUrl || item.image_url,
      storeUrl: item.ebayListingId ? `https://www.ebay.com/itm/${item.ebayListingId}` : null,
      ebayListingId: item.ebayListingId ? String(item.ebayListingId) : null,
      category,
      lane: category,
    };
    try {
      const draft = await createDraft({
        items: [draftItem],
        channel: null,
        format: "short",
        tenantId,
        ownerUserId,
        stockCommercial: style
          ? {
              backgroundId: style.backgroundId,
              mode: "single",
              introText: style.introText,
              outroText: style.outroText,
              fontSize: style.fontSize,
              speed: style.speed,
              voice: style.voice || undefined,
              captionStyle: style.captionStyle || undefined,
              bannerMode: style.bannerMode || "off",
            }
          : null,
      });
      summary.created = true;
      summary.draftId = draft.id;
      summary.kind = style ? "stock-commercial" : "plain";
      item.videoDraftId = draft.id;
      item.draftKind = summary.kind;
      await markVideoDraftCreated({ tenantId, sku, draftId: draft.id, restCall });
    } catch (err) {
      summary.skipped = "draft_failed";
      summary.error = String(err.message || "Draft could not be created.").slice(0, 200);
    }
  }
  return results;
}

module.exports = {
  NOT_USED_SITES,
  CARRY_SITES,
  defaultRestCall,
  recordNewEbayListing,
  listNewEbayListings,
  assessCarryOver,
  saveCarryOverReport,
  markVideoDraftCreated,
  createWaitingVideoDrafts,
  summarizeCarry,
};

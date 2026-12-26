"use strict";
// lib/stockPhotoFinder.js
// "Find stock photo" for stock items: search FREE sources by brand + item
// name (and barcode, when the item has one, through the existing catalog
// lookups in lib/productLookupService.js), show 3-6 candidates with their
// source and licence in plain words, and — only when Josh taps one — make
// it photo 1 while his own tag/condition photos stay after it, never
// removed. Nothing is ever replaced or added automatically.
//
// Offered ONLY on items marked New / New with tags. On used items eBay
// needs real photos of the actual item, so the finder stays off and says
// so plainly. The permanently blocked Base Set 2 Charizard 4/130 is
// refused before any search or save (and never named, per listingGuards).
//
// Free sources only: Openverse (commercial-use filter), Wikimedia Commons
// (free licences only), and catalog images whose reuse licence is stated
// (Open Food Facts photos are CC BY-SA per their terms; other catalog
// images without a stated reuse licence are used to enrich the search
// words only, never offered as candidates).

const { findBlockedListing } = require("./listingGuards");
const { stockStage, stockPhotoChanges } = require("./stockList");

const USED_WARNING =
  "Used items need real photos of the actual item — eBay requires your own photos for used items, and a stock picture would only be a reference. Find stock photo is off for this item; use Take photo for your own pictures.";
const NO_CONDITION_WARNING =
  "Set the condition to New or New with tags before using a stock photo. Used items always need real photos of the actual item.";
const BLOCKED_ERROR = "This item can't be given a stock photo.";
const MAX_CANDIDATES = 6;

function text(value, max = 300) {
  return String(value ?? "").trim().slice(0, max);
}

function safeHttps(value) {
  try {
    const parsed = new URL(String(value || "").trim());
    if (parsed.protocol !== "https:" || parsed.username || parsed.password) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

/** Only New / New with tags may use a stock photo. Everything else explains why not. */
function stockPhotoEligibility(item) {
  const condition = text(item?.condition, 80).toLowerCase();
  if (condition === "new" || condition === "new with tags") return { eligible: true };
  if (!condition) return { eligible: false, reason: "no_condition", warning: NO_CONDITION_WARNING };
  return { eligible: false, reason: "used", warning: USED_WARNING };
}

function plainLicence(code, version) {
  const cleanVersion = /^\d+\.\d+$/.test(String(version || "")) ? String(version) : "";
  switch (String(code || "").trim().toLowerCase()) {
    case "cc0":
      return { label: "Free to use — no credit needed (CC0)", url: "https://creativecommons.org/publicdomain/zero/1.0/" };
    case "pdm":
      return { label: "Free to use — public domain", url: "https://creativecommons.org/publicdomain/mark/1.0/" };
    case "by":
      return {
        label: `Free to use with credit to the creator (CC BY${cleanVersion ? ` ${cleanVersion}` : ""})`,
        url: `https://creativecommons.org/licenses/by/${cleanVersion || "4.0"}/`,
      };
    case "by-sa":
      return {
        label: `Free to use with credit to the creator, and share-alike (CC BY-SA${cleanVersion ? ` ${cleanVersion}` : ""})`,
        url: `https://creativecommons.org/licenses/by-sa/${cleanVersion || "4.0"}/`,
      };
    default:
      return null;
  }
}

/** Wikimedia LicenseShortName → plain licence, or null when reuse is not free for commercial use. */
function wikimediaLicence(shortName) {
  const raw = text(shortName, 120);
  if (!raw || /non-free|all rights reserved/i.test(raw) || /(^|[- ])NC([- ]|$)/i.test(raw) || /(^|[- ])ND([- ]|$)/i.test(raw)) return null;
  const version = /(\d+\.\d+)/.exec(raw)?.[1] || "";
  if (/^CC0/i.test(raw)) return plainLicence("cc0", version || "1.0");
  if (/^CC BY-SA/i.test(raw)) return plainLicence("by-sa", version);
  if (/^CC BY/i.test(raw)) return plainLicence("by", version);
  if (/public domain/i.test(raw)) return plainLicence("pdm");
  return null;
}

function stripHtml(value, max = 80) {
  return text(String(value || "").replace(/<[^>]*>/g, " "), max).replace(/\s+/g, " ");
}

function candidate({ url, thumbUrl, title, source, licence, licenceUrl, pageUrl }) {
  const cleanUrl = safeHttps(url);
  if (!cleanUrl || !text(source, 200) || !text(licence, 300)) return null;
  return {
    url: cleanUrl,
    thumbUrl: safeHttps(thumbUrl) || cleanUrl,
    title: text(title, 160),
    source: text(source, 200),
    licence: text(licence, 300),
    licenceUrl: safeHttps(licenceUrl) || "",
    pageUrl: safeHttps(pageUrl) || cleanUrl,
  };
}

/** A catalog image becomes a candidate only when its reuse licence is stated. */
function catalogCandidateFor(product) {
  const url = product?.imageUrl || product?.image;
  if (!url) return null;
  const stated = text(product.licence || product.license || product.reuseLicence, 300);
  if (stated) {
    return candidate({
      url,
      thumbUrl: url,
      title: product.title || "",
      source: `Product catalog (${text(product.source, 80) || "catalog"})`,
      licence: stated,
      licenceUrl: product.licenceUrl || product.licenseUrl || "",
      pageUrl: product.pageUrl || product.url || url,
    });
  }
  if (String(product.source || "").trim().toLowerCase() === "openfoodfacts") {
    // Open Food Facts terms: product images are CC BY-SA (credit the product page).
    return candidate({
      url,
      thumbUrl: url,
      title: product.title || "",
      source: "Open Food Facts (product catalog)",
      licence: "Free to use with credit and share-alike (CC BY-SA) — Open Food Facts community photo",
      licenceUrl: "https://creativecommons.org/licenses/by-sa/3.0/deed.en",
      pageUrl: product.upc ? `https://world.openfoodfacts.org/product/${encodeURIComponent(String(product.upc))}` : url,
    });
  }
  return null;
}

async function searchOpenverse(query, fetchImpl) {
  const url =
    `https://api.openverse.org/v1/images/?q=${encodeURIComponent(query)}` +
    `&license_type=commercial&page_size=10&fields=url,foreign_landing_url,license,license_version,title,creator`;
  const res = await fetchImpl(url, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`Openverse HTTP ${res.status}`);
  const data = await res.json().catch(() => null);
  const rows = Array.isArray(data?.results) ? data.results : [];
  return rows.flatMap((row) => {
    const licence = plainLicence(row?.license, row?.license_version);
    if (!licence) return [];
    const found = candidate({
      url: row.url,
      thumbUrl: row.url,
      title: row.title || "",
      source: row.creator ? `Openverse — photo by ${text(row.creator, 80)}` : "Openverse",
      licence: licence.label,
      licenceUrl: licence.url,
      pageUrl: row.foreign_landing_url || row.url,
    });
    return found ? [found] : [];
  });
}

async function searchWikimedia(query, fetchImpl) {
  const search = `${query} filetype:bitmap`;
  const url =
    `https://commons.wikimedia.org/w/api.php?action=query&format=json&generator=search` +
    `&gsrsearch=${encodeURIComponent(search)}&gsrlimit=10&prop=imageinfo&iiprop=url%7Csize%7Cextmetadata&iiurlwidth=640`;
  const res = await fetchImpl(url, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`Wikimedia HTTP ${res.status}`);
  const data = await res.json().catch(() => null);
  const pages = data?.query?.pages && typeof data.query.pages === "object" ? Object.values(data.query.pages) : [];
  return pages.flatMap((page) => {
    const info = Array.isArray(page?.imageinfo) ? page.imageinfo[0] : null;
    if (!info) return [];
    const meta = info.extmetadata || {};
    const licence = wikimediaLicence(meta.LicenseShortName?.value || meta.UsageTerms?.value || "");
    if (!licence) return [];
    const creator = stripHtml(meta.Artist?.value || "");
    const found = candidate({
      url: info.url,
      thumbUrl: info.thumburl || info.url,
      title: page.title || "",
      source: creator ? `Wikimedia Commons — photo by ${creator}` : "Wikimedia Commons",
      licence: licence.label,
      licenceUrl: licence.url,
      pageUrl: info.descriptionurl || info.url,
    });
    return found ? [found] : [];
  });
}

function itemBarcode(item) {
  return text(
    item?.barcode || item?.upc || item?.gtin || item?.listing_config?.barcode || item?.listing_config?.upc || "",
    40
  );
}

/**
 * Search free sources for one stock item. Read-only: never saves anything.
 * deps: { fetchImpl, catalogLookup(barcode) } — catalogLookup defaults to
 * the existing productLookupService barcode lookup (loaded lazily).
 */
async function searchStockPhotos(item, { fetchImpl = fetch, catalogLookup = null, limit = MAX_CANDIDATES } = {}) {
  if (!item || typeof item !== "object") return { ok: false, error: "Choose an item first.", candidates: [] };
  if (findBlockedListing(item)) return { ok: false, blocked: true, error: BLOCKED_ERROR, candidates: [] };
  const eligibility = stockPhotoEligibility(item);
  if (!eligibility.eligible) {
    return { ok: true, eligible: false, warning: eligibility.warning, candidates: [], query: "" };
  }

  let brand = text(item.brand || item.listing_config?.brand, 80);
  let title = text(item.title || item.name, 200);
  let catalogCandidate = null;
  const barcode = itemBarcode(item);
  if (barcode) {
    try {
      const lookup =
        catalogLookup ||
        (async (code) => {
          const { lookupProductByBarcode } = await import("./productLookupService.js");
          return lookupProductByBarcode(code);
        });
      const product = await lookup(barcode);
      if (product && product.source !== "unavailable") {
        brand = brand || text(product.brand, 80);
        if (!title) title = text(product.title, 200);
        catalogCandidate = catalogCandidateFor(product);
      }
    } catch { /* catalog enrichment is best-effort; free search still runs */ }
  }
  const query = [brand, title].filter(Boolean).join(" ").trim();
  if (!query) return { ok: true, eligible: true, query, candidates: [], note: "Give the item a name first, then Find stock photo can search." };

  const settled = await Promise.allSettled([searchOpenverse(query, fetchImpl), searchWikimedia(query, fetchImpl)]);
  const fromSources = settled.flatMap((r) => (r.status === "fulfilled" ? r.value : []));
  const failures = settled.filter((r) => r.status === "rejected").length;
  const seen = new Set();
  const candidates = [];
  for (const found of [catalogCandidate, ...fromSources]) {
    if (!found || seen.has(found.url)) continue;
    seen.add(found.url);
    candidates.push(found);
    if (candidates.length >= Math.max(1, Math.min(MAX_CANDIDATES, Number(limit) || MAX_CANDIDATES))) break;
  }
  if (!candidates.length && failures === settled.length) {
    return { ok: false, eligible: true, query, error: "The free photo sources could not be reached just now. Try Find stock photo again in a minute.", candidates: [] };
  }
  return {
    ok: true,
    eligible: true,
    query,
    candidates,
    note: candidates.length ? null : `No free stock photos found for "${query}". Try the button again with fewer words, or take your own photo.`,
  };
}

function sanitizeCandidate(raw) {
  return candidate({
    url: raw?.url,
    thumbUrl: raw?.thumbUrl,
    title: raw?.title || "",
    source: raw?.source || "",
    licence: raw?.licence || raw?.license || "",
    licenceUrl: raw?.licenceUrl || raw?.licenseUrl || "",
    pageUrl: raw?.pageUrl || raw?.url || "",
  });
}

function isMissingColumnError(err) {
  return err?.pgCode === "42703" || /42703|photo_sources/i.test(String(err?.message || ""));
}

/**
 * Make the chosen photo photo 1. Josh's own photos stay after it and are
 * never removed. The photo's source + licence are stored with it in the
 * products.photo_sources JSONB column (added by migration
 * 202612280001_stock_photo_sources.sql; until that is applied the photo
 * still applies and the result says the licence note could not be saved).
 * deps: { findItem, updateItem } default to supabaseInventory.
 */
async function applyStockPhoto({ tenantId, sku, candidate: rawCandidate, findItem, updateItem, now = Date.now() } = {}) {
  const chosen = sanitizeCandidate(rawCandidate);
  if (!chosen) return { ok: false, status: 400, error: "Choose one of the photos first." };
  const inventory = require("./supabaseInventory");
  const find = findItem || inventory.getStockItem;
  const update = updateItem || inventory.updateStockItem;
  const current = await find(tenantId, sku);
  if (!current) return { ok: false, status: 404, error: "Item not found" };
  if (findBlockedListing(current)) return { ok: false, status: 403, error: BLOCKED_ERROR };
  const eligibility = stockPhotoEligibility(current);
  if (!eligibility.eligible) return { ok: false, status: 400, error: eligibility.warning };
  const stage = stockStage(current);
  if (stage === "listed" || stage === "sold") {
    return { ok: false, status: 400, error: "This item is on a selling site. Its photos are managed there, so a stock photo can't be added here." };
  }
  const step = stockPhotoChanges(current, chosen.url);
  if (!step.ok) return { ok: false, status: 400, error: step.error };

  const entry = { ...chosen, chosenAt: new Date(now).toISOString() };
  const existing = Array.isArray(current.photo_sources) ? current.photo_sources : [];
  const photoSources = [...existing.filter((e) => e?.url !== chosen.url), entry];
  const hasColumn = Object.prototype.hasOwnProperty.call(current, "photo_sources");
  const changes = { ...step.changes, approved_at: null };

  let saved = null;
  let provenanceStored = false;
  try {
    if (hasColumn) {
      saved = await update(tenantId, sku, { ...changes, photo_sources: photoSources }, current.updated_at);
      provenanceStored = Boolean(saved);
    } else {
      saved = await update(tenantId, sku, changes, current.updated_at);
    }
  } catch (err) {
    if (!hasColumn || !isMissingColumnError(err)) {
      return { ok: false, status: 500, error: "That photo could not be saved right now. Try again in a minute." };
    }
    try {
      saved = await update(tenantId, sku, changes, current.updated_at);
    } catch {
      return { ok: false, status: 500, error: "That photo could not be saved right now. Try again in a minute." };
    }
  }
  if (!saved) return { ok: false, status: 409, error: "This item changed while you were editing it. Reload and try again." };
  return {
    ok: true,
    item: saved,
    provenanceStored,
    note: provenanceStored
      ? null
      : "Photo 1 is set. Its licence note could not be saved yet — the server update for photo licences has not been applied.",
  };
}

module.exports = {
  USED_WARNING,
  NO_CONDITION_WARNING,
  BLOCKED_ERROR,
  MAX_CANDIDATES,
  stockPhotoEligibility,
  plainLicence,
  wikimediaLicence,
  catalogCandidateFor,
  sanitizeCandidate,
  searchStockPhotos,
  applyStockPhoto,
};

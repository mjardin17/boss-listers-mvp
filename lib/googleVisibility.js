// lib/googleVisibility.js
// "What a shopper sees on Google" for each live listing.
// Searches go through the local SearXNG on this PC (free), using its Google Programmable
// Search engines: "google cse" for Google Search and "google cse images" for Google Images.
// Google Shopping only shows items sent through a Google Merchant Center feed, so it is
// reported as "not checked" until a feed exists. Nothing here changes any listing.
// Every function takes its fetch implementation, so tests run without the network.

const SEARX_URL_DEFAULT = "http://127.0.0.1:8888";
const ENGINES = { web: "google cse", images: "google cse images" };
const TIMEOUT_MS = 25000;
const PRICE_TOLERANCE = 0.01; // 1 percent, so rounding never raises a flag
const SHOPPING_NOTE = "Google Shopping only shows items sent through a Google Merchant Center feed. The feed is /api/feeds/google. This check does not read Shopping results.";

/** The listing id inside a store link, so a Google result can be matched to the exact listing. */
function listingIdFromUrl(url) {
  const s = String(url || "");
  const m = s.match(/ebay\.[a-z.]+\/itm\/(?:[^/?#]+\/)?(\d{9,15})/i)
    || s.match(/etsy\.com\/(?:[a-z-]+\/)?listing\/(\d+)/i)
    || s.match(/[?&]item=(\d{9,15})/i);
  return m ? m[1] : null;
}

/** First dollar price written in a snippet or title, or null. */
function priceFromText(text) {
  const m = String(text || "").match(/(?:US\s*)?\$\s?(\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)/);
  return m ? Number(m[1].replace(/,/g, "")) : null;
}

/** The search words: the listing title plus the site name, without symbols that confuse search. */
function queryFor(listing) {
  const title = String(listing.title || "").replace(/["|]/g, " ").replace(/\s+/g, " ").trim().slice(0, 150);
  const site = listing.site === "etsy" ? "etsy" : "ebay";
  return title ? `${title} ${site}` : "";
}

async function searchGoogle({ query, kind, searxUrl = SEARX_URL_DEFAULT, fetchImpl = fetch }) {
  const engine = ENGINES[kind];
  const url = `${searxUrl.replace(/\/+$/, "")}/search?format=json&engines=${encodeURIComponent(engine)}&q=${encodeURIComponent(query)}`;
  const r = await fetchImpl(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!r.ok) throw new Error(`search HTTP ${r.status}`);
  const body = await r.json();
  const blocked = (body.unresponsive_engines || []).find((e) => e[0] === engine);
  if (blocked) throw new Error(`Google blocked the search (${blocked[1]})`);
  return (body.results || []).map((x, i) => ({
    rank: i + 1,
    title: String(x.title || ""),
    url: String(x.url || ""),
    snippet: String(x.content || ""),
    image: String(x.img_src || x.thumbnail_src || ""),
  }));
}

/** Finds this listing among the Google results by its listing id. */
function findListing(results, listingId) {
  if (!listingId) return null;
  return results.find((r) => listingIdFromUrl(r.url) === String(listingId)) || null;
}

/** Plain-word problems for one listing, from what Google showed. */
function flagsFor(listing, web, images) {
  const flags = [];
  if (!listing.imageUrl) flags.push("The listing has no photo");
  if (web.error && images.error) return [...flags, "Google could not be checked this time"];
  if (!web.error && !web.found) flags.push("Not found in Google Search");
  if (!images.error && !images.found) flags.push("Photo not found in Google Images");
  if (web.found && web.price != null && Number(listing.price) > 0) {
    const diff = Math.abs(web.price - Number(listing.price)) / Number(listing.price);
    if (diff > PRICE_TOLERANCE) flags.push(`Google shows $${web.price.toFixed(2)} but the listing is $${Number(listing.price).toFixed(2)}`);
  }
  return flags;
}

/**
 * Checks one listing on Google Search and Google Images.
 * @param {{ site: string, listingId: string, title: string, price: number|null, imageUrl: string|null, url: string }} listing
 */
async function checkListing(listing, { searxUrl, fetchImpl = fetch } = {}) {
  const query = queryFor(listing);
  const run = async (kind) => {
    try {
      const results = await searchGoogle({ query, kind, searxUrl, fetchImpl });
      const hit = findListing(results, listing.listingId);
      if (!hit) return { found: false, results: results.length };
      const price = priceFromText(`${hit.snippet} ${hit.title}`);
      return { found: true, rank: hit.rank, title: hit.title, url: hit.url, snippet: hit.snippet.slice(0, 300), image: hit.image || null, price };
    } catch (err) {
      return { found: false, error: err.message };
    }
  };
  const web = await run("web");
  const images = await run("images");
  return {
    site: listing.site,
    listingId: listing.listingId,
    title: listing.title,
    price: listing.price ?? null,
    imageUrl: listing.imageUrl || null,
    url: listing.url,
    query,
    checkedAt: new Date().toISOString(),
    google: { web, images, shopping: { status: "not_checked", note: SHOPPING_NOTE } },
    flags: flagsFor(listing, web, images),
  };
}

/** Totals for the top of the page. */
function summarize(rows) {
  const out = { total: rows.length, inSearch: 0, inImages: 0, missing: 0, priceWrong: 0, flagged: 0, errors: 0 };
  for (const r of rows) {
    if (r.google.web.found) out.inSearch++;
    if (r.google.images.found) out.inImages++;
    if (!r.google.web.found && !r.google.images.found && !(r.google.web.error && r.google.images.error)) out.missing++;
    if (r.flags.some((f) => f.startsWith("Google shows $"))) out.priceWrong++;
    if (r.flags.length) out.flagged++;
    if (r.google.web.error && r.google.images.error) out.errors++;
  }
  return out;
}

/** Order to check in: never-checked first, then the longest since last check. Keeps each run small. */
function pickBatch(listings, previous, limit) {
  const last = new Map((previous || []).map((r) => [`${r.site}:${r.listingId}`, Date.parse(r.checkedAt) || 0]));
  return [...listings]
    .sort((a, b) => (last.get(`${a.site}:${a.listingId}`) || 0) - (last.get(`${b.site}:${b.listingId}`) || 0))
    .slice(0, limit);
}

/** Puts fresh rows in place of old ones and drops listings that are no longer live. */
function mergeResults(previous, fresh, liveKeys) {
  const map = new Map((previous || []).map((r) => [`${r.site}:${r.listingId}`, r]));
  for (const r of fresh) map.set(`${r.site}:${r.listingId}`, r);
  return [...map.values()].filter((r) => liveKeys.has(`${r.site}:${r.listingId}`));
}

module.exports = { listingIdFromUrl, priceFromText, queryFor, searchGoogle, findListing, flagsFor, checkListing, summarize, pickBatch, mergeResults, ENGINES, SHOPPING_NOTE };

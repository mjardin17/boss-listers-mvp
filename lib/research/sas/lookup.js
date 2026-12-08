// lib/research/sas/lookup.js
// The one entry point: any input (product name, Amazon link, ASIN, barcode) -> Amazon pages -> analysis.
// Polite by design: one request at a time with a pause between Amazon pages, a short retry only to ride out a rate limit, no
// cookies, no login. When Amazon blocks the address the answer says so and points at the PC fallback; nothing is filled in.
const { fetchPageRetry, sleep } = require("../http");
const { parseInput } = require("./input");
const { parseProductPage } = require("./amazonPage");
const { parseOffers } = require("./amazonOffers");
const { parseSearch } = require("./amazonSearch");
const { analyzeListing } = require("./analyze");
const { getSettings } = require("./settings");
const { gatherEbay, resolveEbay } = require("./ebayData");

const BASE = "https://www.amazon.com";
const PC_FALLBACK = "Amazon blocked this lookup (it answers scripts, even on a home PC, with a bot check: \"Click the button below to continue shopping\"). Nothing was invented. Open the product page in your own browser, press Ctrl+S to save the page as \"Webpage, HTML only\", then run node scripts/sas-lookup.js --page saved.html --cost 8 on your PC (or press \"Use a saved Amazon page\" on /research). Type the price with --price if Amazon hid it. For a list of other sellers, save the \"See All Buying Options\" panel too (--offers).";

// One Amazon request at a time, at least `gapMs` apart, across every lookup in this server process.
let lastAt = 0;
let chain = Promise.resolve();
function gate(gapMs) {
  const run = chain.then(async () => {
    const wait = lastAt + gapMs - Date.now();
    if (wait > 0) await sleep(wait);
    lastAt = Date.now();
  });
  chain = run.catch(() => {});
  return run;
}

async function getAmazon(url, { fetchImpl, gapMs, retryPauseMs, onPage }) {
  await gate(gapMs);
  const page = await fetchPageRetry(url, { fetchImpl }, { tries: 2, pauseMs: retryPauseMs });
  // An empty body is how Amazon's bot challenge answers some requests (HTTP 202, no content).
  if (page.ok && (!page.text || page.text.trim().length < 50 || page.status === 202)) return { ok: false, reason: "blocked by the site (empty bot-challenge page)", blocked: true };
  if (!page.ok) return { ...page, blocked: /blocked|HTTP 5(03|29)|HTTP 429|HTTP 403|timed out/.test(page.reason || "") };
  if (onPage) { try { onPage(url, page.text, page.status); } catch { /* saving a copy must never break a lookup */ } }
  return page;
}

const searchUrl = (q) => `${BASE}/s?k=${encodeURIComponent(q)}`;
const productUrl = (asin) => `${BASE}/dp/${asin}`;
const offersUrl = (asin) => `${BASE}/gp/aod/ajax?asin=${asin}&pc=dp&experienceId=aodAjaxMain`;

function fail(error, extra = {}) { return { ok: false, error, ...extra }; }

// opts: { cost, settings, pick (ASIN to open from a search), fetchImpl, gapMs, retryPauseMs, sellabilityImpl, date, ebayMonthlyUnits, overrides, searchText (from a photo) }
async function lookupProduct(raw, opts = {}) {
  const fetchOpts = { fetchImpl: opts.fetchImpl, gapMs: opts.gapMs == null ? 3500 : opts.gapMs, retryPauseMs: opts.retryPauseMs == null ? 5000 : opts.retryPauseMs, onPage: opts.onPage };
  const settings = getSettings(opts.settings || {});
  // A page saved from the browser needs no search and no ASIN: it is read as it is.
  const input = opts.pageHtml && !/^B0[A-Z0-9]{8}$/i.test(String(raw || "").trim()) ? { ok: true, kind: "page" } : opts.pick ? parseInput(opts.pick) : parseInput(raw);
  if (!input.ok) return fail(input.error, { input });
  const trace = [];
  let candidates = null;
  let asin = input.asin || null;
  let matchedBy = input.kind === "asin" ? (input.from === "link" ? "Amazon link" : "ASIN") : input.kind === "page" ? "saved page" : null;

  if (!asin && input.kind !== "page") {
    const q = input.kind === "upc" ? input.code : input.keyword;
    const s = await getAmazon(searchUrl(q), fetchOpts);
    trace.push({ step: "search", query: q, ok: s.ok, reason: s.reason || null });
    if (!s.ok) return fail(s.blocked ? "Amazon blocked the search." : `Amazon search failed: ${s.reason}`, { blocked: Boolean(s.blocked), fallback: s.blocked ? PC_FALLBACK : null, trace, input });
    const parsed = parseSearch(s.text);
    if (!parsed.ok) return fail(input.kind === "upc" ? `Amazon has no listing for barcode ${q}. Try the product name.` : `No Amazon results for "${q}".`, { trace, input });
    candidates = parsed.items;
    asin = candidates[0].asin;
    matchedBy = input.kind === "upc" ? `barcode ${q} (Amazon search: confirm it is the same product)` : `name search (top non-sponsored result; ${candidates.length} candidates)`;
  }

  const p = opts.pageHtml ? { ok: true, text: opts.pageHtml } : await getAmazon(productUrl(asin), fetchOpts);
  if (opts.pageHtml && p.text.trim().length < 50) return fail("The saved page is empty.", { input });
  trace.push({ step: "product page", asin, ok: p.ok, reason: p.reason || null });
  if (!p.ok) return fail(p.blocked ? "Amazon blocked the product page." : `Amazon product page failed: ${p.reason}`, { blocked: Boolean(p.blocked), fallback: p.blocked ? PC_FALLBACK : null, asin, candidates, matchedBy, trace, input });
  const listing = parseProductPage(p.text);
  if (!listing.ok) return fail(`Could not read the Amazon page: ${listing.reason}.`, { asin, candidates, trace, input, notFound: Boolean(listing.notFound) });
  if (!listing.asin) listing.asin = asin;

  let offers = null;
  if (opts.offersHtml !== undefined) offers = opts.offersHtml ? parseOffers(opts.offersHtml) : null;
  else {
    const o = await getAmazon(offersUrl(listing.asin), fetchOpts);
    trace.push({ step: "offers list", ok: o.ok, reason: o.reason || null });
    offers = o.ok ? parseOffers(o.text) : { ok: false, reason: o.reason, blocked: Boolean(o.blocked) };
  }

  let sellability = null;
  try {
    const check = opts.sellabilityImpl || require("../sellability").checkSellability;
    sellability = await check({ title: listing.title, brand: listing.brand });
    if (sellability && sellability.ok === false) sellability = null;
  } catch { sellability = null; }

  const ebayRaw = await gatherEbay({ ...(opts.ebayInput || {}), monthlyUnits: (opts.ebayInput || {}).monthlyUnits != null ? opts.ebayInput.monthlyUnits : opts.ebayMonthlyUnits }, listing, { token: opts.ebayToken, fetchImpl: opts.ebayFetchImpl, base: opts.ebayBase });
  const ebay = resolveEbay(ebayRaw);
  const result = analyzeListing({ listing, offers, cost: opts.cost, settings, sellability, date: opts.date, ebayMonthlyUnits: opts.ebayMonthlyUnits, overrides: opts.overrides || {}, ebay });
  if (!result.ok) return { ...result, asin: listing.asin || asin, candidates, trace, input, matchedBy, snapshot: { listing, offers: offers && offers.ok ? offers : null, sellability, ebayBrowse: ebayRaw.browse && ebayRaw.browse.ok ? ebayRaw.browse : null, matchedBy, fetchedAt: (opts.date || new Date()).toISOString(), source: opts.pageHtml ? "saved page" : "amazon.com live" } };
  return {
    ...result, asin: listing.asin, matchedBy, candidates, trace, input,
    offersRead: Boolean(offers && offers.ok), offers: offers && offers.ok ? { counts: offers.counts, totalOffers: offers.totalOffers, complete: offers.complete, lowestNew: offers.lowestNew, list: offers.offers.slice(0, 12) } : (offers ? { error: offers.reason, blocked: Boolean(offers.blocked) } : null),
    fetchedAt: (opts.date || new Date()).toISOString(),
    source: opts.pageHtml ? "saved page" : "amazon.com live",
    // What was read from Amazon, kept so a new cost, setting or correction re-works the numbers without asking Amazon again.
    snapshot: { listing, offers: offers && offers.ok ? offers : null, sellability, ebayBrowse: ebayRaw.browse && ebayRaw.browse.ok ? ebayRaw.browse : null, matchedBy, fetchedAt: (opts.date || new Date()).toISOString(), source: opts.pageHtml ? "saved page" : "amazon.com live" },
  };
}

// Re-work the numbers from a snapshot: no network. Used when the cost, settings or a correction changes.
async function recomputeAsync(snapshot, opts = {}) {
  // Same as recompute, but also re-reads eBay sold data (CSV text / typed numbers) sent with the request. No network: the Browse result is the one saved in the snapshot.
  const raw = await gatherEbay({ ...(opts.ebayInput || {}), monthlyUnits: (opts.ebayInput || {}).monthlyUnits != null ? opts.ebayInput.monthlyUnits : opts.ebayMonthlyUnits }, snapshot && snapshot.listing, { token: null });
  raw.browse = snapshot && snapshot.ebayBrowse ? snapshot.ebayBrowse : null;
  return recompute(snapshot, { ...opts, ebay: resolveEbay(raw) });
}

function recompute(snapshot, opts = {}) {
  if (!snapshot || typeof snapshot !== "object" || !snapshot.listing) return fail("There is no saved lookup to recalculate. Look the product up again.");
  const settings = getSettings(opts.settings || {});
  const ebay = opts.ebay || resolveEbay({ manual: { monthlyUnits: opts.ebayMonthlyUnits }, browse: snapshot.ebayBrowse || null });
  const result = analyzeListing({ listing: snapshot.listing, offers: snapshot.offers || null, cost: opts.cost, settings, sellability: snapshot.sellability || null, date: opts.date, ebayMonthlyUnits: opts.ebayMonthlyUnits, overrides: opts.overrides || {}, ebay });
  if (!result.ok) return { ...result, snapshot, asin: snapshot.listing.asin || null };
  const offers = snapshot.offers && snapshot.offers.ok ? snapshot.offers : null;
  return {
    ...result, asin: snapshot.listing.asin || null, matchedBy: snapshot.matchedBy || null, candidates: null, trace: [{ step: "recalculated from the saved lookup", ok: true }],
    offersRead: Boolean(offers), offers: offers ? { counts: offers.counts, totalOffers: offers.totalOffers, complete: offers.complete, lowestNew: offers.lowestNew, list: offers.offers.slice(0, 12) } : null,
    fetchedAt: snapshot.fetchedAt || null, source: snapshot.source || "saved lookup", snapshot,
  };
}

module.exports = { lookupProduct, recompute, recomputeAsync, PC_FALLBACK, searchUrl, productUrl, offersUrl };

// Photo -> identify (barcode in the photo, else the vision model) -> the same lookup. Barcode first (exact), then the phrase.
async function lookupFromPhoto(buffer, mimeType, opts = {}) {
  const { identifyPhoto } = require("./photo");
  const id = await identifyPhoto(buffer, mimeType, opts.photoDeps || {});
  if (!id.ok) return { ok: false, error: id.error, limit: id.limit || null, photo: { methods: id.methods, notes: id.notes } };
  const photo = { methods: id.methods, notes: id.notes, upc: id.upc || null, query: id.query || null, brand: id.brand || null, productName: id.productName || null };
  let r = null;
  if (id.upc) {
    r = await lookupProduct(id.upc, opts);
    if (r.ok) return { ...r, photo };
    if (r.blocked || !id.query) return { ...r, photo };
    photo.notes.push(`Barcode ${id.upc} found no Amazon listing, so the product name was searched instead.`);
  }
  r = await lookupProduct(id.query, opts);
  return { ...r, photo };
}

module.exports.lookupFromPhoto = lookupFromPhoto;

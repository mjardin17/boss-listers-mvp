// lib/research/pipeline.js
// Product finder: demand evidence (Amazon Best Sellers rank, Google Trends) -> sourcing evidence (AliExpress price + orders)
// -> eBay fees and profit -> ranked list. Every source can fail on its own; a failed source is reported in `sources`, never faked.
const amazon = require("./amazonBestsellers");
const ali = require("./aliexpress");
const trends = require("./googleTrends");
const { ebayActivePrices } = require("./ebayActive");
const { genericQuery, sharesWords, looksLikeAccessory, tokens, STOP } = require("./keywords");
const { checkVero } = require("../listofa/vero");
const score = require("./score");
const { excludeReason } = require("./filters");
const { checkSellability } = require("./sellability");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function trendFor(titleTokens, trendItems) {
  const set = new Set(titleTokens);
  let best = null;
  for (const t of trendItems || []) {
    const words = tokens(t.term).filter((w) => !STOP.has(w) && w.length > 2);
    if (words.length && words.every((w) => set.has(w)) && (!best || (t.trafficNumber || 0) > (best.trafficNumber || 0))) best = t;
  }
  return best;
}

/**
 * @param {object} o
 *  categories: slugs from amazonBestsellers.CATEGORIES   perCategory: how many Best Sellers rows to look at in each
 *  sourcePerCategory: how many top rows per category get an AliExpress lookup (each lookup is one page fetch)
 *  fetchImpl/pauseMs: for tests and politeness     opts: score.DEFAULTS overrides
 */
async function runResearch({ categories = ["toys-and-games", "tools"], kind = "bestsellers", perCategory = 20, sourcePerCategory = 8, fetchImpl, pauseMs = 3000, maxLookups = 12, opts = {}, useTrends = true, ebayToken, onProgress = () => {} } = {}) {
  const sources = [];
  const candidates = [];
  const tr = useTrends ? await trends.fetchTrends({ fetchImpl }) : { ok: false, items: [], reason: "off" };
  sources.push({ source: "Google Trends daily feed", ok: tr.ok, detail: tr.ok ? `${tr.items.length} trending searches` : tr.reason });

  for (const slug of categories) {
    onProgress(`Amazon ${slug}`);
    const res = await amazon.fetchCategory(slug, { kind, pages: 1, fetchImpl, pauseMs, retryPauseMs: pauseMs ? 5000 : 0 });
    sources.push({ source: `Amazon ${kind === "new" ? "New Releases" : "Best Sellers"}: ${(amazon.CATEGORIES[slug] || {}).label || slug}`, ok: res.ok, detail: res.ok ? `${res.items.length} products read` : res.reason, url: res.items[0] && res.items[0].sourceUrl });
    candidates.push(...res.items.slice(0, perCategory).map((it, i) => ({ ...it, lookup: i < sourcePerCategory })));
    if (pauseMs) await sleep(pauseMs);
  }

  // Best-ranked rows from every category come first, so the lookup budget is spread across categories.
  candidates.sort((a, b) => a.rank - b.rank);
  const out = [];
  const skipped = [];
  let aliOk = 0, aliFail = 0, aliLast = null, aliBlocked = 0, lookups = 0;
  for (const c of candidates) {
    const why = excludeReason(c.title);
    if (why) { skipped.push({ title: c.title, reason: why, url: c.url, rank: c.rank, category: c.category }); continue; }
    const { query, brandWords } = genericQuery(c.title);
    const vero = checkVero({ title: c.title });
    const brandRisk = ["Moderate Risk", "High VeRO Risk", "Prohibited"].includes(vero.riskLevel);
    const trendHit = trendFor(tokens(c.title), tr.items);
    let sourcing = null, aliNote = null, aliUrl = null, suspicious = null, rejected = null;
    if (c.lookup && !brandRisk && query && aliBlocked < 2 && lookups < maxLookups) {
      lookups++;
      onProgress(`AliExpress: ${query}`);
      const r = await ali.searchAliExpress(query, { fetchImpl, retryPauseMs: pauseMs ? 4000 : 0 });
      aliUrl = r.url || null;
      if (r.ok) {
        aliOk++;
        const same = r.items.filter((h) => sharesWords(query, h.title) && !looksLikeAccessory(h.title, c.title));
        sourcing = score.pickSourcing(same, { ...score.DEFAULTS, ...opts });
        // A source price under 12% of the Amazon price is more often a different or smaller product than a real bargain.
        if (sourcing && c.price && sourcing.cost < c.price * 0.12) { const bad = sourcing; rejected = bad; sourcing = null; suspicious = `Source price $${bad.cost.toFixed(2)} is under 12% of the $${c.price.toFixed(2)} Amazon price: probably not the same product. The match was dropped; open the search to judge it yourself.`; }
        if (!sourcing) aliNote = `AliExpress had ${r.items.length} results but none matched the product with enough orders`;
        aliBlocked = 0;
      } else { aliFail++; aliLast = r.reason; aliNote = `AliExpress lookup failed: ${r.reason}`; aliBlocked = /blocked|timed out|HTTP (429|503)/.test(r.reason) ? aliBlocked + 1 : 0; }
      if (pauseMs) await sleep(pauseMs);
    } else if (brandRisk) aliNote = `Brand-name item (${vero.reason.split(".")[0]}): buy genuine stock only, no look-alike sourcing`;
    else if (aliBlocked >= 2) aliNote = "AliExpress blocked this run after repeated bot checks, so it was not asked again. Try again later.";
    else if (!c.lookup || lookups >= maxLookups) aliNote = "Not looked up (ranked below the sourcing cut-off)";

    let ebay = null;
    if ((ebayToken !== undefined ? ebayToken : process.env.EBAY_APP_TOKEN) && c.lookup && query) ebay = await ebayActivePrices(query, { token: ebayToken, fetchImpl });
    const ev = score.evaluate({ amazonPrice: c.price, ebay, sourcing }, opts);
    // A brand's Amazon rank is demand for that brand, not for a plain look-alike: a sourced item then stands on its AliExpress orders only.
    const brandDemand = Boolean(sourcing) && brandWords.length > 0;
    const demand = score.demandScore({ rank: brandDemand ? NaN : c.rank, reviews: brandDemand ? NaN : c.reviews, trendHit, aliSold: sourcing && sourcing.best.sold });
    if (brandDemand) demand.evidence.unshift(`Amazon rank #${c.rank} belongs to the brand "${brandWords.join(" ")}", not counted for a plain version`);
    out.push({
      id: c.asin,
      title: c.title,
      searchPhrase: query,
      category: c.category,
      amazon: { rank: c.rank, price: c.price, rating: c.rating, reviews: c.reviews, url: c.url, listUrl: c.sourceUrl, kind: c.kind },
      trend: trendHit ? { term: trendHit.term, traffic: trendHit.traffic } : null,
      demand,
      brandRisk: brandRisk ? { level: vero.riskLevel, reason: vero.reason } : null,
      matchWarning: suspicious,
      rejectedSource: rejected ? { cost: rejected.cost, url: rejected.best.url, title: rejected.best.title } : null,
      brandWords,
      brandNote: brandWords.length ? `The Amazon title may start with a brand (${brandWords.join(" ")}). Only list a plain, unbranded version; never copy the brand, logo or a patented design.` : null,
      sourcing: sourcing ? { cost: sourcing.cost, low: sourcing.low, top: sourcing.top.map((t) => ({ title: t.title, price: t.price, sold: t.sold, soldText: t.soldText, rating: t.rating, freeShipping: t.freeShipping, url: t.url })), searchUrl: aliUrl } : { note: aliNote, searchUrl: aliUrl },
      ebay: ebay && ebay.ok ? { median: ebay.median, count: ebay.count, low: ebay.low, high: ebay.high, sample: ebay.sample } : (ebay ? { note: ebay.reason } : null),
      money: { sellPrice: ev.sellPrice, sellPriceBasis: ev.sellPriceBasis, sellPriceAssumed: ev.sellPriceAssumed, cost: ev.cost ?? null, costBasis: ev.costBasis, profit: ev.profit || null, maxBuy: ev.maxBuy ?? null },
      lane: sourcing ? "source-cheap" : (brandRisk ? "buy-genuine" : "buy-at-or-below"),
      opportunity: score.opportunity({ demand: demand.score, profit: ev.profit, assumed: ev.sellPriceAssumed, hasSourcing: Boolean(sourcing), brandRisk, noBuyPrice: !sourcing && ev.maxBuy === 0, brandNote: brandWords.length > 0, suspicious: false }),
    });
  }
  if (aliOk + aliFail) sources.push({ source: "AliExpress search", ok: aliOk > 0, detail: `${aliOk} lookups worked, ${aliFail} failed${aliLast ? ` (${aliLast})` : ""}` });
  const ebayOn = Boolean(ebayToken !== undefined ? ebayToken : process.env.EBAY_APP_TOKEN);
  if (skipped.length) sources.push({ source: "Skipped as not resellable", ok: true, detail: `${skipped.length} items (digital, Amazon devices, heavy, restricted)` });
  sources.push({ source: "eBay active listings (official API)", ok: ebayOn, detail: ebayOn ? "used for sell prices where eBay had 3 or more matches" : "skipped: EBAY_APP_TOKEN not set, sell price is an assumption" });

  // Tier 1: sourced with a real profit. Tier 2: no source but a buy price that works. Tier 3: nothing workable. Then by score.
  const tier = (r) => (r.lane === "source-cheap" && r.money.profit && r.money.profit.profitable ? 1 : r.money.maxBuy > 0 ? 2 : 3);
  out.forEach((r) => { r.tier = tier(r); });
  out.sort((a, b) => a.tier - b.tier || b.opportunity - a.opportunity);
  out.forEach((r, i) => { r.position = i + 1; });
  const skipRecalls = Boolean(opts && opts.skipRecalls);
  for (const r of out) {
    onProgress(`Sell check: ${r.title.slice(0, 40)}`);
    r.sellability = await checkSellability({
      title: r.title, brandWords: r.brandWords, lane: r.lane, searchPhrase: r.searchPhrase, fetchImpl, skipRecalls,
    });
  }
  return { generatedAt: new Date().toISOString(), options: { categories, kind, perCategory, sourcePerCategory, ...score.DEFAULTS, ...opts }, sources, skipped, results: out };
}

module.exports = { runResearch, trendFor };

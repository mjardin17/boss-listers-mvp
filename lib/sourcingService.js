"use strict";

const { buildTrendCandidates, mergeSoldComps, parseSearxResults, rankOffers, safeUrl } = require("./sourcingFinder");
const { fetchPage } = require("./research/http");
const supplierSources = require("./dropship/sources");

async function scanTrending({ orders = [], googleItems = [], fetchComps, now = Date.now(), limit = 16 } = {}) {
  const candidates = buildTrendCandidates({ orders, googleItems, now, limit });
  const compByTitle = {};
  if (typeof fetchComps === "function") {
    await Promise.all(candidates.map(async (candidate) => {
      try { compByTitle[candidate.title] = await fetchComps(candidate.title); } catch { compByTitle[candidate.title] = null; }
    }));
  }
  return mergeSoldComps(candidates, compByTitle);
}

async function searchSearx(query, { env = process.env, fetchImpl = fetch } = {}) {
  if (!env.SEARXNG_URL) return [];
  try {
    const base = String(env.SEARXNG_URL).replace(/\/+$/, "");
    const url = new URL(/\/search$/i.test(base) ? base : `${base}/search`);
    url.searchParams.set("q", `${String(query).slice(0, 160)} buy price`);
    url.searchParams.set("format", "json");
    url.searchParams.set("language", "en-US");
    const response = await fetchImpl(url.toString(), { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(12000) });
    if (!response.ok) return [];
    return parseSearxResults(await response.json());
  } catch { return []; }
}

async function searchFirecrawl(query, { env = process.env, fetchImpl = fetch } = {}) {
  const attempts = [];
  if (env.SCRAPER_URL) attempts.push({ base: env.SCRAPER_URL, key: env.SCRAPER_API_KEY || "", label: "Firecrawl-compatible scraper" });
  if (env.FIRECRAWL_API_KEY) attempts.push({ base: "https://api.firecrawl.dev", key: env.FIRECRAWL_API_KEY, label: "Firecrawl" });
  for (const attempt of attempts) {
    try {
      const response = await fetchImpl(`${String(attempt.base).replace(/\/+$/, "")}/v1/search`, {
        method: "POST", headers: { "Content-Type": "application/json", ...(attempt.key ? { Authorization: `Bearer ${attempt.key}` } : {}) },
        body: JSON.stringify({ query: `${String(query).slice(0, 160)} buy price`, limit: 8 }), signal: AbortSignal.timeout(12000),
      });
      if (!response.ok) continue;
      const body = await response.json();
      const rows = Array.isArray(body?.data?.web) ? body.data.web : Array.isArray(body?.data) ? body.data : [];
      const normalized = rows.map((row) => ({ source: attempt.label, title: row.title, url: row.url, content: row.description || row.markdown || row.content })).map((row) => require("./sourcingFinder").normalizeSearchResult(row, row.source)).filter(Boolean);
      if (normalized.length) return normalized;
    } catch { /* try the next configured Firecrawl-compatible source */ }
  }
  return [];
}

async function searchCheapestSources(query, { env = process.env, fetchImpl = fetch, fetchComps, supplierSearchers, skipSources = [], preferredSources = [] } = {}) {
  const q = String(query || "").trim().replace(/\s+/g, " ").slice(0, 160);
  if (q.length < 2) return { ok: false, error: "Enter an item name to search." };
  const normalizeSource = (value) => String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const skipped = new Set((Array.isArray(skipSources) ? skipSources : []).map(normalizeSource));
  const preferred = new Set((Array.isArray(preferredSources) ? preferredSources : []).map(normalizeSource));
  const isSkipped = (source) => skipped.has(normalizeSource(source));
  const deps = { env, fetchImpl, polite: { fetch: (url) => fetchPage(url, { fetchImpl, timeoutMs: 12000 }) } };
  const defaults = [
    { source: "eBay", search: () => supplierSources.searchEbay(q, deps) },
    { source: "Amazon", search: () => supplierSources.searchAmazon(q, deps) },
    { source: "Walmart", search: () => supplierSources.searchWalmart(q, deps) },
    { source: "AliExpress", search: () => supplierSources.searchAliExpress(q, deps) },
  ];
  const searchers = supplierSearchers ? supplierSearchers.map((search) => ({ search })) : defaults;
  const activeSearchers = searchers.filter((entry) => !entry.source || !isSkipped(entry.source));
  const [official, searx, firecrawl, comps] = await Promise.all([
    Promise.all(activeSearchers.map(async ({ search }) => { try { return await search(); } catch { return null; } })),
    isSkipped("SearXNG") ? [] : searchSearx(q, { env, fetchImpl }),
    isSkipped("Firecrawl") ? [] : searchFirecrawl(q, { env, fetchImpl }),
    typeof fetchComps === "function" && !isSkipped("eBay") ? Promise.resolve().then(() => fetchComps(q)).catch(() => null) : Promise.resolve(null),
  ]);
  const sellMedian = Number(comps?.range?.midpoint ?? comps?.median);
  const sellMedianValid = Number.isFinite(sellMedian) && sellMedian > 0 && Number(comps?.count) > 0 ? Math.round(sellMedian * 100) / 100 : null;
  const offers = [];
  const sourceStatus = [];
  for (const source of [...skipped]) sourceStatus.push({ source, status: "skipped_by_lesson", detail: "Skipped by a recent step-specific Morning Run lesson." });
  for (const result of official) {
    const reports = Array.isArray(result) ? result : result ? [result] : [];
    for (const report of reports) {
      if (!report || isSkipped(report.source)) continue;
      sourceStatus.push({ source: report.source, status: report.status, detail: report.detail });
      for (const item of report.items || []) {
        if (item.kind === "mention" || !safeUrl(item.url) || isSkipped(item.source || report.source)) continue;
        offers.push({ ...item, source: item.source || report.source });
      }
    }
  }
  offers.push(...searx.filter((offer) => !isSkipped(offer.source)), ...firecrawl.filter((offer) => !isSkipped(offer.source)));
  const unique = new Map();
  for (const offer of offers) {
    const key = `${offer.url}|${offer.price ?? "unknown"}`;
    if (!unique.has(key)) unique.set(key, offer);
  }
  const ranked = rankOffers([...unique.values()], sellMedianValid);
  if (preferred.size) ranked.sort((a, b) => Number(preferred.has(normalizeSource(b.source))) - Number(preferred.has(normalizeSource(a.source))));
  ranked.splice(30);
  return {
    ok: true,
    query: q,
    soldComps: sellMedianValid ? { median: sellMedianValid, count: Number(comps.count), provider: comps.provider || "eBay sold comps", sourceUrls: (comps.sourceUrls || []).filter(safeUrl).slice(0, 3) } : null,
    offers: ranked,
    sources: [...sourceStatus, { source: "SearXNG", status: env.SEARXNG_URL ? (searx.length ? "ok" : "no_results") : "not_connected", detail: searx.length ? `${searx.length} search results; prices shown only when present in result text.` : env.SEARXNG_URL ? "No verified result pages returned." : "SEARXNG_URL is not set." }, { source: "Firecrawl", status: env.FIRECRAWL_API_KEY || env.SCRAPER_URL ? (firecrawl.length ? "ok" : "no_results") : "not_connected", detail: firecrawl.length ? `${firecrawl.length} result pages; prices shown only when present in result text.` : "No configured Firecrawl-compatible search returned results." }],
    note: sellMedianValid ? "Profit is estimated only when both the sold-comps median and a source price plus known shipping are available. Search-result prices should be verified at checkout." : "No verified eBay sold-comps median was returned; profit estimates are withheld.",
  };
}

module.exports = { scanTrending, searchSearx, searchFirecrawl, searchCheapestSources };

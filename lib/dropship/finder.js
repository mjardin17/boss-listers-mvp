// lib/dropship/finder.js
// Query the supplier sources, score each real hit, and return a report of
// at most 10. This does not save drafts. A score is only as complete as
// the prices and sold counts the sources actually returned.

const { sharesWords, genericQuery } = require("../research/keywords");
const { excludeReason } = require("../research/filters");
const { checkVero } = require("../listofa/vero");
const { scoreFind } = require("./score");
const sources = require("./sources");
const { createPoliteMonitor } = require("./polite");

function asFetchPage(fetchImpl) {
  return async (url, headers) => {
    const res = await fetchImpl(url, { headers, redirect: "follow", signal: AbortSignal.timeout(15000) });
    const text = typeof res.text === "function" ? await res.text() : "";
    return { status: res.status, text, finalUrl: res.url };
  };
}

function sameProduct(a, b) {
  if (a === b) return true;
  if (a.source === b.source && a.id && a.id === b.id) return true;
  const left = genericQuery(a.title).query;
  const right = genericQuery(b.title).query;
  return Boolean((left && sharesWords(left, b.title)) || (right && sharesWords(right, a.title)));
}

function countableSources(members) {
  return [...new Set(members.filter((row) => row.kind !== "mention" && (row.price != null || row.id)).map((row) => row.source))];
}

async function findDropshipProducts({ query, env = process.env, fetchImpl = fetch, polite, pauseMs = 0, limit = 10 } = {}) {
  const phrase = sources.searchPhrase(query);
  if (!phrase || phrase.length < 2) return { ok: false, error: "Enter a product search of at least two characters." };
  const monitor = polite || createPoliteMonitor({ fetchPage: asFetchPage(fetchImpl) });
  const deps = { env: env || {}, fetchImpl, polite: monitor };
  const calls = [
    ["eBay Browse", () => sources.searchEbay(phrase, deps)],
    ["AliExpress", () => sources.searchAliExpress(phrase, deps)],
    ["Walmart", () => sources.searchWalmart(phrase, deps)],
    ["Amazon PA-API", () => sources.searchAmazon(phrase, deps)],
    ["TikTok Shop", () => sources.searchTikTok(phrase, deps)],
    ["Web search", () => sources.searchWeb(phrase, deps)],
  ];
  const reports = [];
  for (const [name, call] of calls) {
    try {
      const result = await call();
      const rows = Array.isArray(result) ? result : [result];
      reports.push(...rows);
    } catch (err) {
      reports.push({ source: name, status: "failed", detail: err.message || "source failed", items: [] });
    }
    if (pauseMs) await new Promise((resolve) => setTimeout(resolve, pauseMs));
  }

  let sold = { ok: false, status: "not connected", reason: "Sold comps were not checked.", count: null, prices: [] };
  try {
    sold = await sources.searchSoldComps(phrase, deps);
  } catch (err) {
    sold = { ok: false, status: "failed", reason: err.message, count: null, prices: [] };
  }
  reports.push({ source: "Sold comps", status: sold.ok ? "ok" : (sold.status || "failed"), detail: sold.reason, items: [] });

  const items = reports.flatMap((row) => row.items || []);
  const skipped = [];
  const finds = [];
  const seen = new Set();
  for (const hit of items) {
    if (!hit || hit.kind === "mention" || !hit.title) continue;
    const key = `${hit.source}:${hit.id || hit.url || hit.title}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const why = excludeReason(hit.title);
    if (why) {
      skipped.push({ title: hit.title, reason: why, url: hit.url || null });
      continue;
    }
    const members = items.filter((other) => sameProduct(hit, other));
    const names = countableSources(members.length ? members : [hit]);
    const queryMatch = sharesWords(phrase, hit.title);
    const sellPrices = members
      .filter((other) => other.source !== hit.source && other.price != null && other.kind !== "mention")
      .map((other) => other.price);
    if (queryMatch && sold.ok) sellPrices.push(...sold.prices.filter((price) => price != null));
    const vero = checkVero({ title: hit.title });
    const brandBlocked = vero.riskLevel === "High VeRO Risk" || vero.riskLevel === "Prohibited";
    const scored = scoreFind({
      buyPrice: hit.price,
      sellPrices,
      soldCount: Number.isFinite(hit.sold) ? hit.sold : null,
      soldCompCount: queryMatch && sold.ok ? sold.count : null,
      singleUnit: hit.singleUnit === true || hit.singleUnit === false ? hit.singleUnit : null,
      sourceCount: names.length,
      freeShipping: hit.freeShipping === true || hit.freeShipping === false ? hit.freeShipping : null,
      shippingCost: hit.shippingCost,
    });
    finds.push({
      id: hit.id,
      title: hit.title,
      url: hit.url || null,
      image: hit.image || null,
      supplier: hit.source,
      buyPrice: hit.price != null ? hit.price : null,
      currency: hit.currency || null,
      sellPrices: sellPrices.map((price) => price),
      soldCount: Number.isFinite(hit.sold) ? hit.sold : null,
      soldCompCount: queryMatch && sold.ok ? sold.count : null,
      singleUnit: hit.singleUnit === true || hit.singleUnit === false ? hit.singleUnit : null,
      freeShipping: hit.freeShipping === true || hit.freeShipping === false ? hit.freeShipping : null,
      shippingCost: Number.isFinite(Number(hit.shippingCost)) ? Number(hit.shippingCost) : null,
      sources: names,
      sourceCount: names.length,
      score: scored,
      draftAllowed: Boolean(scored.suggested && !brandBlocked && (hit.url || hit.id)),
      brandRisk: brandBlocked || vero.riskLevel === "Moderate Risk" ? { level: vero.riskLevel, reason: vero.reason } : null,
      note: hit.note || null,
    });
  }

  finds.sort((a, b) => b.score.total - a.score.total || String(a.title).localeCompare(String(b.title)));
  const cap = Math.max(1, Math.min(10, Number(limit) || 10));
  return {
    ok: true,
    reportOnly: true,
    query: phrase,
    generatedAt: new Date().toISOString(),
    sources: reports.map(({ source, status, detail }) => ({ source, status, detail })),
    skipped,
    results: finds.slice(0, cap),
  };
}

module.exports = { findDropshipProducts, sameProduct };

"use strict";

const { ebayProfit } = require("./listofa/profitCalculator");
const { tokens, STOP } = require("./research/keywords");

const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const cleanText = (v, max = 160) => String(v || "").replace(/\s+/g, " ").trim().slice(0, max);
const safeUrl = (v) => { try { const u = new URL(String(v)); return u.protocol === "https:" && !u.username && !u.password && u.href.length <= 2000 ? u.toString() : null; } catch { return null; } };

function titleKey(value) { return tokens(String(value || "")).filter((x) => !STOP.has(x) && x.length > 1).join(" "); }
function overlap(a, b) {
  const aa = new Set(titleKey(a).split(" ").filter(Boolean));
  const bb = new Set(titleKey(b).split(" ").filter(Boolean));
  if (!aa.size || !bb.size) return 0;
  let both = 0;
  for (const word of aa) if (bb.has(word)) both++;
  return both / Math.min(aa.size, bb.size);
}

function summarizeOwnSales(orders = [], now = Date.now()) {
  const rows = new Map();
  for (const order of Array.isArray(orders) ? orders : []) {
    if (!/ebay/i.test(String(order.marketplace || ""))) continue;
    const soldAt = new Date(order.sold_at || order.created_at || "").getTime();
    if (!Number.isFinite(soldAt) || soldAt < now - 90 * 86400000 || soldAt > now + 86400000) continue;
    const daysAgo = (now - soldAt) / 86400000;
    for (const line of Array.isArray(order.order_items) ? order.order_items : []) {
      const title = cleanText(line.title || line.name || "", 120);
      if (title.length < 3) continue;
      const key = titleKey(title);
      if (!key) continue;
      const row = rows.get(key) || { title, recentSold: 0, previousSold: 0, lastSoldAt: null };
      const quantity = Math.max(1, Math.min(99, Number(line.quantity) || 1));
      if (daysAgo <= 30) row.recentSold += quantity;
      else if (daysAgo <= 60) row.previousSold += quantity;
      if (!row.lastSoldAt || soldAt > new Date(row.lastSoldAt).getTime()) row.lastSoldAt = new Date(soldAt).toISOString();
      rows.set(key, row);
    }
  }
  return [...rows.values()];
}

function buildTrendCandidates({ googleItems = [], orders = [], now = Date.now(), limit = 16 } = {}) {
  const own = summarizeOwnSales(orders, now);
  const candidates = new Map();
  for (const sale of own) {
    const key = titleKey(sale.title);
    candidates.set(key, { ...sale, googleTrend: null });
  }
  for (const trend of Array.isArray(googleItems) ? googleItems : []) {
    const term = cleanText(trend.term, 120);
    if (!term || titleKey(term).length < 3) continue;
    const matched = own.filter((sale) => overlap(term, sale.title) >= 0.5).sort((a, b) => b.recentSold - a.recentSold)[0];
    const key = matched ? titleKey(matched.title) : titleKey(term);
    const current = candidates.get(key) || { title: matched?.title || term, recentSold: matched?.recentSold || 0, previousSold: matched?.previousSold || 0, lastSoldAt: matched?.lastSoldAt || null, googleTrend: null };
    current.googleTrend = { term, traffic: cleanText(trend.traffic, 40), trafficNumber: Number(trend.trafficNumber) || 0, source: "Google Trends daily RSS" };
    candidates.set(key, current);
  }
  return [...candidates.values()].map((candidate) => {
    const growth = candidate.recentSold - candidate.previousSold;
    const compBoost = Number(candidate.compCount) || 0;
    const trendScore = (candidate.googleTrend ? 30 + Math.min(15, Math.log10(Math.max(1, candidate.googleTrend.trafficNumber || 1)) * 3) : 0)
      + Math.min(30, candidate.recentSold * 6)
      + (growth > 0 ? Math.min(20, growth * 5) : 0)
      + Math.min(20, compBoost * 2);
    return { ...candidate, salesGrowth: growth, trendScore: round2(trendScore) };
  }).sort((a, b) => b.trendScore - a.trendScore || b.recentSold - a.recentSold || a.title.localeCompare(b.title)).slice(0, Math.max(1, Math.min(30, limit)));
}

function mergeSoldComps(candidates, compByTitle = {}) {
  return candidates.map((candidate) => {
    const comp = compByTitle[candidate.title] || null;
    const median = Number(comp?.range?.midpoint ?? comp?.median);
    const count = Math.max(0, Number(comp?.count) || 0);
    return {
      ...candidate,
      soldComps: Number.isFinite(median) && median > 0 && count > 0 ? { median: round2(median), count, provider: cleanText(comp.provider || "eBay sold comps", 60), sourceUrls: (comp.sourceUrls || []).filter((u) => safeUrl(u)).slice(0, 3) } : null,
      compCount: count,
      trendScore: round2(candidate.trendScore + Math.min(20, count * 2)),
    };
  }).sort((a, b) => b.trendScore - a.trendScore || b.recentSold - a.recentSold).map((row, i) => ({ ...row, rank: i + 1 }));
}

function observedPrice(text) {
  const value = String(text || "");
  const patterns = [/(?:US\$|USD\s*\$|\$)\s*([0-9]{1,6}(?:,[0-9]{3})*(?:\.\d{1,2})?)/i, /\b([0-9]{1,6}(?:\.\d{1,2})?)\s*USD\b/i];
  for (const pattern of patterns) {
    const m = value.match(pattern);
    if (m) { const n = Number(m[1].replace(/,/g, "")); if (Number.isFinite(n) && n > 0) return round2(n); }
  }
  return null;
}

function normalizeSearchResult(row, source = "Web search") {
  const title = cleanText(row.title, 200);
  const url = safeUrl(row.url || row.link);
  if (!title || !url) return null;
  const snippet = cleanText(row.content || row.description || row.snippet || row.text || "", 700);
  const price = Number(row.price);
  const currency = String(row.currency || "").toUpperCase();
  const structuredPrice = Number.isFinite(price) && price > 0 && (!currency || currency === "USD");
  const unknownSupplierCurrency = row.kind === "supplier" && !currency && row.source === "AliExpress";
  const verifiedPrice = structuredPrice && !unknownSupplierCurrency ? round2(price) : currency && currency !== "USD" || unknownSupplierCurrency ? null : observedPrice(`${title} ${snippet}`);
  const explicitShipping = snippet.match(/(?:shipping|delivery)\s*[:\-]?\s*(?:US\$|\$)\s*([0-9]+(?:\.\d{1,2})?)/i);
  const freeShipping = row.freeShipping === true || /free\s+(?:shipping|delivery)/i.test(snippet);
  return {
    source,
    title,
    url,
    price: verifiedPrice,
    priceEvidence: verifiedPrice == null ? null : (structuredPrice ? "structured source result" : "price shown in search result; verify on linked page"),
    shippingCost: freeShipping ? 0 : explicitShipping ? round2(Number(explicitShipping[1])) : (row.shippingCost != null && Number.isFinite(Number(row.shippingCost)) && Number(row.shippingCost) >= 0 ? round2(Number(row.shippingCost)) : null),
    shippingEvidence: freeShipping ? (row.kind === "supplier" ? "free shipping from structured source result" : "free shipping stated in search result; verify on linked page") : explicitShipping ? "shipping amount shown in search result; verify on linked page" : (row.shippingCost != null ? "shipping from structured source result" : null),
    shippingNote: cleanText(row.shippingNote || "", 200) || null,
    currency: row.currency || (verifiedPrice == null ? null : "USD"),
    snippet,
  };
}

function estimateProfit({ soldMedian, sourcePrice, shippingCost, shippingEvidence = "", actualPostage = 6.5, promotedRate = 2 } = {}) {
  if (soldMedian == null || sourcePrice == null || shippingCost == null || soldMedian === "" || sourcePrice === "" || shippingCost === "") return null;
  const sell = Number(soldMedian), price = Number(sourcePrice), ship = Number(shippingCost);
  if (![sell, price, ship].every(Number.isFinite) || sell <= 0 || price <= 0 || ship < 0) return null;
  const result = ebayProfit({ listPrice: sell, cogs: price + ship, actualPostage, promotedRate });
  const snippetShipping = /search result/i.test(shippingEvidence);
  return { netProfit: result.netProfit, ebayFees: result.totalFees, marketplacePostage: result.postage, sourceLandedCost: round2(price + ship), roiPercent: result.roiPercent, assumptions: { actualPostage, promotedRate, buyerShippingCharged: 0, sourceShippingVerified: !snippetShipping, sourceShippingEvidence: shippingEvidence || "amount returned by source" }, note: `Estimate uses the verified sold-comps median, eBay fee math, $${actualPostage.toFixed(2)} outbound postage, 2% promoted listing fee, and $0 buyer-paid shipping${snippetShipping ? "; source shipping came from search text and needs verification" : ""}.` };
}

function rankOffers(offers, soldMedian) {
  return (Array.isArray(offers) ? offers : []).map((offer) => {
    const row = normalizeSearchResult(offer, offer.source || "Marketplace");
    if (!row) return null;
    const shippingCost = row.shippingCost;
    const profit = estimateProfit({ soldMedian, sourcePrice: row.price, shippingCost, shippingEvidence: row.shippingEvidence });
    return { ...row, landedCost: row.price != null && shippingCost != null ? round2(row.price + shippingCost) : null, estimatedProfit: profit };
  }).filter(Boolean).sort((a, b) => {
    if (a.landedCost == null && b.landedCost == null) return (a.price ?? Infinity) - (b.price ?? Infinity);
    if (a.landedCost == null) return 1;
    if (b.landedCost == null) return -1;
    return a.landedCost - b.landedCost;
  });
}

function parseSearxResults(body) {
  const rows = Array.isArray(body?.results) ? body.results : [];
  return rows.map((row) => normalizeSearchResult({ title: row.title, url: row.url, content: row.content }, "SearXNG")).filter(Boolean).slice(0, 8);
}

module.exports = { summarizeOwnSales, buildTrendCandidates, mergeSoldComps, observedPrice, normalizeSearchResult, estimateProfit, rankOffers, parseSearxResults, titleKey, overlap, safeUrl };

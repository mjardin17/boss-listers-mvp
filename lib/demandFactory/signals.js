"use strict";
// lib/demandFactory/signals.js
// Real demand evidence only. Every source returns { ok, evidence, sourceUrl,
// fetchedAt } or { ok: false, reason }. Nothing is ever invented in place of a
// failed source. Free public pages only, no paid AI, no paid data.

const { fetchPage } = require("../research/http");
const { fetchTrends } = require("../research/googleTrends");
const amazon = require("../research/amazonBestsellers");
const { ebayActivePrices } = require("../research/ebayActive");
const { isBlocked } = require("./niches");

const nowIso = () => new Date().toISOString();

// --- Google Trends (free public RSS, already wired in lib/research) ---
async function googleTrendsSignal({ fetchImpl } = {}) {
  const tr = await fetchTrends({ fetchImpl });
  if (!tr.ok) return { source: "google-trends", ok: false, reason: tr.reason || "Google Trends feed did not answer", fetchedAt: nowIso() };
  const hits = (tr.items || []).filter((t) => !isBlocked(t.term));
  return {
    source: "google-trends", ok: true,
    evidence: hits.slice(0, 20).map((t) => ({ kind: "trend", term: t.term, traffic: t.traffic, trafficNumber: t.trafficNumber })),
    sourceUrl: tr.url || "https://trends.google.com/trending/rss?geo=US",
    fetchedAt: nowIso(),
  };
}

// --- Amazon Best Sellers (free public page, already wired in) ---
async function amazonSignal({ category = "toys-and-games", fetchImpl, pauseMs = 0 } = {}) {
  const res = await amazon.fetchCategory(category, { kind: "bestsellers", pages: 1, fetchImpl, pauseMs, retryPauseMs: 0 });
  if (!res.ok) return { source: "amazon-bestsellers", ok: false, reason: res.reason || "Amazon page did not answer", fetchedAt: nowIso() };
  const items = (res.items || []).filter((i) => !isBlocked(i.title));
  return {
    source: "amazon-bestsellers", ok: true,
    evidence: items.slice(0, 20).map((i) => ({ kind: "bestseller", rank: i.rank, title: i.title, price: i.price, reviews: i.reviews, url: i.url })),
    sourceUrl: (res.items[0] && res.items[0].sourceUrl) || `https://www.amazon.com${(amazon.CATEGORIES[category] || {}).path || ""}`,
    fetchedAt: nowIso(),
  };
}

// --- Etsy public search (public page only, read only) ---
function parseEtsySearch(html) {
  const text = String(html || "");
  const out = [];
  const re = /data-listing-id="(\d+)"[^>]*>/g;
  let m;
  const seen = new Set();
  while ((m = re.exec(text)) && out.length < 20) {
    if (seen.has(m[1])) continue;
    seen.add(m[1]);
    const slice = text.slice(m.index, m.index + 4000);
    const titleM = slice.match(/aria-label="([^"]{10,200})"/) || slice.match(/<h3[^>]*>[\s\S]*?<a[^>]*>([^<]{10,200})</);
    const priceM = slice.match(/\$([\d,]+\.\d{2})/);
    const title = titleM ? titleM[1].replace(/&amp;/g, "&").replace(/&quot;/g, '"').trim() : "";
    if (!title || isBlocked(title)) continue;
    out.push({ kind: "etsy-listing", listingId: m[1], title, price: priceM ? Number(priceM[1].replace(/,/g, "")) : null, url: `https://www.etsy.com/listing/${m[1]}` });
  }
  return out;
}

async function etsySignal({ query = "printable planner", fetchImpl } = {}) {
  if (isBlocked(query)) return { source: "etsy-public", ok: false, reason: "blocked term", fetchedAt: nowIso() };
  const url = `https://www.etsy.com/search?q=${encodeURIComponent(query)}`;
  const page = await fetchPage(url, { fetchImpl });
  if (!page.ok) return { source: "etsy-public", ok: false, reason: page.reason || "Etsy page did not answer", fetchedAt: nowIso() };
  const items = parseEtsySearch(page.text);
  if (!items.length) return { source: "etsy-public", ok: false, reason: "no listings found on the public page", fetchedAt: nowIso() };
  const prices = items.map((i) => i.price).filter((p) => Number.isFinite(p));
  const median = prices.length ? prices.sort((a, b) => a - b)[Math.floor(prices.length / 2)] : null;
  return {
    source: "etsy-public", ok: true,
    evidence: items.map((i) => ({ ...i, medianPrice: median })),
    sourceUrl: url, fetchedAt: nowIso(),
  };
}

// --- Pinterest Trends (public trends page, read only) ---
function parsePinterestTrends(html) {
  const text = String(html || "");
  const out = [];
  // Pinterest Trends embeds JSON with interest data; fall back to visible terms.
  const jsonMatch = text.match(/"interestName"\s*:\s*"([^"]{2,80})"/g);
  if (jsonMatch) {
    for (const raw of jsonMatch.slice(0, 20)) {
      const term = raw.match(/"interestName"\s*:\s*"([^"]+)"/)[1];
      if (term && !isBlocked(term)) out.push({ kind: "pinterest-trend", term });
    }
    if (out.length) return out;
  }
  const re = /<a[^>]+href="\/trends\/[^"]*"[^>]*>([^<]{2,80})<\/a>/g;
  let m;
  while ((m = re.exec(text)) && out.length < 20) {
    const term = m[1].replace(/&amp;/g, "&").trim();
    if (term && !isBlocked(term)) out.push({ kind: "pinterest-trend", term });
  }
  return out;
}

async function pinterestSignal({ fetchImpl } = {}) {
  const url = "https://trends.pinterest.com/";
  const page = await fetchPage(url, { fetchImpl });
  if (!page.ok) return { source: "pinterest-trends", ok: false, reason: page.reason || "Pinterest Trends page did not answer", fetchedAt: nowIso() };
  const items = parsePinterestTrends(page.text);
  if (!items.length) return { source: "pinterest-trends", ok: false, reason: "no trend terms found on the public page", fetchedAt: nowIso() };
  return { source: "pinterest-trends", ok: true, evidence: items, sourceUrl: url, fetchedAt: nowIso() };
}

// --- Reddit (official API only; needs client credentials, else not connected) ---
async function redditSignal({ query = "printable", env = process.env, fetchImpl = fetch } = {}) {
  const id = env.REDDIT_CLIENT_ID, secret = env.REDDIT_CLIENT_SECRET;
  if (!id || !secret) {
    return { source: "reddit", ok: false, reason: "not connected: REDDIT_CLIENT_ID / REDDIT_CLIENT_SECRET not set", fetchedAt: nowIso(), notConnected: true };
  }
  try {
    const tokenRes = await fetchImpl("https://www.reddit.com/api/v1/access_token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString("base64")}` },
      body: new URLSearchParams({ grant_type: "client_credentials" }).toString(),
      signal: AbortSignal.timeout(15000),
    });
    if (!tokenRes.ok) return { source: "reddit", ok: false, reason: `Reddit token request returned HTTP ${tokenRes.status}`, fetchedAt: nowIso() };
    const tokenBody = await tokenRes.json();
    const searchRes = await fetchImpl(`https://oauth.reddit.com/search.json?q=${encodeURIComponent(query)}&limit=25`, {
      headers: { Authorization: `Bearer ${tokenBody.access_token}`, "User-Agent": "BossListers/1.0 (demand factory)" },
      signal: AbortSignal.timeout(15000),
    });
    if (!searchRes.ok) return { source: "reddit", ok: false, reason: `Reddit search returned HTTP ${searchRes.status}`, fetchedAt: nowIso() };
    const data = await searchRes.json();
    const posts = (data.data && data.data.children || []).map((c) => c.data).filter(Boolean);
    return {
      source: "reddit", ok: true,
      evidence: posts.slice(0, 20).map((p) => ({ kind: "reddit-post", title: String(p.title || "").slice(0, 120), subreddit: p.subreddit, score: p.score, url: `https://www.reddit.com${p.permalink || ""}` })),
      sourceUrl: `https://www.reddit.com/search/?q=${encodeURIComponent(query)}`,
      fetchedAt: nowIso(),
    };
  } catch (err) {
    return { source: "reddit", ok: false, reason: `Reddit request failed: ${err.message}`, fetchedAt: nowIso() };
  }
}

// --- Joshua's own marketplace data (real sold history) ---
async function ownSoldSignal({ tenantId, ownSalesFn } = {}) {
  if (!tenantId) return { source: "own-sold", ok: false, reason: "no tenant", fetchedAt: nowIso() };
  try {
    const fn = ownSalesFn || require("../ownSoldHistory").ownSales;
    const sales = await fn(tenantId);
    const clean = (sales || []).filter((s) => !isBlocked(s.title));
    return {
      source: "own-sold", ok: true,
      evidence: clean.slice(0, 20).map((s) => ({ kind: "own-sale", title: s.title, price: s.price, soldAt: s.soldAt, itemId: s.itemId })),
      sourceUrl: "eBay SoldList (own account, last 60 days)",
      fetchedAt: nowIso(),
    };
  } catch (err) {
    return { source: "own-sold", ok: false, reason: `own sold history did not answer: ${err.message}`, fetchedAt: nowIso() };
  }
}

// --- eBay active listings (official API, needs token) ---
async function ebaySignal({ query, token, fetchImpl } = {}) {
  const res = await ebayActivePrices(query, { token, fetchImpl });
  if (!res.ok) return { source: "ebay-active", ok: false, reason: res.reason || "eBay did not answer", fetchedAt: nowIso(), skipped: !!res.skipped };
  return {
    source: "ebay-active", ok: true,
    evidence: [{ kind: "ebay-active", query, count: res.count, median: res.median, low: res.low, high: res.high, sample: res.sample }],
    sourceUrl: `https://www.ebay.com/sch/i.html?_nkw=${encodeURIComponent(query)}`,
    fetchedAt: nowIso(),
  };
}

module.exports = {
  googleTrendsSignal, amazonSignal, etsySignal, parseEtsySearch,
  pinterestSignal, parsePinterestTrends, redditSignal, ownSoldSignal, ebaySignal,
};

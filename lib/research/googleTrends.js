// lib/research/googleTrends.js
// Google's public "Daily Search Trends" RSS (same feed Josh's merch scanner reads). approx_traffic is Google's own figure.
const { fetchPage } = require("./http");
const URLS = ["https://trends.google.com/trending/rss?geo=US", "https://trends.google.com/trends/trendingsearches/daily/rss?geo=US"];

const decode = (s) => String(s || "").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").trim();
const tag = (block, name) => { const m = block.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`)); return m ? decode(m[1].replace(/<!\[CDATA\[|\]\]>/g, "")) : ""; };

function parseTrafficNumber(s) {
  const m = String(s || "").replace(/,/g, "").match(/([\d.]+)\s*([KkMm])?\+?/);
  if (!m) return null;
  return Math.round(Number(m[1]) * (m[2] ? (/k/i.test(m[2]) ? 1e3 : 1e6) : 1));
}

function parseTrendsRss(xml) {
  const items = [];
  for (const m of String(xml || "").matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const term = tag(m[1], "title");
    if (!term) continue;
    const traffic = tag(m[1], "ht:approx_traffic");
    items.push({ term, traffic, trafficNumber: parseTrafficNumber(traffic), news: tag(m[1], "ht:news_item_title") || null, newsUrl: tag(m[1], "ht:news_item_url") || null });
  }
  return items;
}

async function fetchTrends({ fetchImpl } = {}) {
  for (const url of URLS) {
    const page = await fetchPage(url, { fetchImpl });
    if (!page.ok) continue;
    const items = parseTrendsRss(page.text);
    if (items.length) return { ok: true, items, url };
  }
  return { ok: false, items: [], reason: "Google Trends feed did not answer" };
}

module.exports = { parseTrendsRss, fetchTrends, parseTrafficNumber };

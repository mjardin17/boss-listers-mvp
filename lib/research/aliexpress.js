// lib/research/aliexpress.js
// AliExpress public search pages: price and orders ("sold") are real figures shown to every shopper. Used as the SOURCING cost
// evidence for plain, unbranded goods. The page carries its result list as JSON inside the HTML (itemList.content).
const { fetchPageRetry } = require("./http");

const SEARCH = "https://www.aliexpress.com/w/wholesale-";

// Reads the JSON array that follows `"content":[` after `"itemList":{`, honouring strings and nesting.
function extractContentArray(html) {
  const key = '"itemList":{"content":[';
  const start = String(html).indexOf(key);
  if (start < 0) return null;
  const from = start + key.length - 1;
  let depth = 0, inStr = false, esc = false;
  for (let i = from; i < html.length; i++) {
    const c = html[i];
    if (inStr) { if (esc) esc = false; else if (c === "\\") esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true;
    else if (c === "[") depth++;
    else if (c === "]") { depth--; if (depth === 0) { try { return JSON.parse(html.slice(from, i + 1)); } catch { return null; } } }
  }
  return null;
}

// "1K+ sold" "65 sold" "10,000+ sold" -> number (the lower bound AliExpress shows)
function parseSold(desc) {
  const m = String(desc || "").replace(/,/g, "").match(/([\d.]+)\s*([kKmM])?\+?\s*sold/);
  if (!m) return null;
  const n = Number(m[1]) * (m[2] ? (/k/i.test(m[2]) ? 1e3 : 1e6) : 1);
  return Number.isFinite(n) ? Math.round(n) : null;
}

function parseSearch(html) {
  const content = extractContentArray(html);
  if (!content) return [];
  const out = [];
  for (const it of content) {
    if (!it || !it.productId) continue;
    const title = it.title && it.title.displayTitle;
    const price = it.prices && it.prices.salePrice && Number(it.prices.salePrice.minPrice);
    if (!title || !Number.isFinite(price)) continue;
    const points = JSON.stringify(it.sellingPoints || []);
    out.push({
      id: String(it.productId),
      title: String(title).replace(/\s+/g, " ").trim(),
      price,
      sold: parseSold(it.trade && it.trade.tradeDesc),
      soldText: (it.trade && it.trade.tradeDesc) || null,
      rating: it.evaluation && Number(it.evaluation.starRating) || null,
      freeShipping: /free shipping/i.test(points),
      url: `https://www.aliexpress.com/item/${it.productId}.html`,
      image: it.image && it.image.imgUrl ? (String(it.image.imgUrl).startsWith("//") ? `https:${it.image.imgUrl}` : it.image.imgUrl) : null,
    });
  }
  return out;
}

const slugify = (q) => String(q || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

async function searchAliExpress(query, { fetchImpl, retryPauseMs = 3000 } = {}) {
  const slug = slugify(query);
  if (!slug) return { ok: false, reason: "empty query", items: [] };
  const url = `${SEARCH}${slug}.html`;
  const page = await fetchPageRetry(url, { fetchImpl }, { tries: 2, pauseMs: retryPauseMs });
  if (!page.ok) return { ok: false, reason: page.reason, items: [], url };
  const items = parseSearch(page.text);
  return { ok: items.length > 0, items, url, reason: items.length ? null : "no products in the page" };
}

module.exports = { parseSearch, parseSold, extractContentArray, searchAliExpress };

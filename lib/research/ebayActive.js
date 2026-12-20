// lib/research/ebayActive.js
// OPTIONAL. When EBAY_APP_TOKEN is set (the same free eBay application token lib/cardPricingEbay.js uses), the finder asks the
// official eBay Browse API for ACTIVE listings of the product and uses their median asking price as the sell price.
// Active listings are asking prices, not completed sales: eBay's sold data is not open to a normal developer account, and
// BossListers does not scrape ebay.com. Without the token this step is skipped and the finder says so.
const API = "https://api.ebay.com/buy/browse/v1/item_summary/search";

const median = (a) => { const s = [...a].sort((x, y) => x - y); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

async function ebayActivePrices(query, { token = process.env.EBAY_APP_TOKEN, fetchImpl = fetch, limit = 50, marketplaceId = process.env.EBAY_MARKETPLACE_ID || "EBAY_US" } = {}) {
  if (!token) return { ok: false, skipped: true, reason: "EBAY_APP_TOKEN is not set" };
  let res;
  try {
    res = await fetchImpl(`${API}?q=${encodeURIComponent(query)}&limit=${limit}&filter=${encodeURIComponent("buyingOptions:{FIXED_PRICE},conditions:{NEW}")}`, {
      headers: { Authorization: `Bearer ${token}`, "X-EBAY-C-MARKETPLACE-ID": marketplaceId },
      signal: AbortSignal.timeout(15000),
    });
  } catch (err) { return { ok: false, reason: `eBay request failed: ${err.message}` }; }
  if (!res.ok) return { ok: false, reason: `eBay returned HTTP ${res.status}` };
  let data;
  try { data = await res.json(); } catch { return { ok: false, reason: "eBay answer could not be read" }; }
  const listings = (data.itemSummaries || [])
    .map((l) => ({ itemId: l.itemId, title: l.title, price: l.price && l.price.currency === "USD" ? Number(l.price.value) : NaN, url: l.itemWebUrl }))
    .filter((l) => Number.isFinite(l.price) && l.price > 0);
  if (listings.length < 3) return { ok: false, reason: `only ${listings.length} matching active listing(s) on eBay` };
  const prices = listings.map((l) => l.price);
  return { ok: true, count: listings.length, total: data.total || null, median: Math.round(median(prices) * 100) / 100, low: Math.min(...prices), high: Math.max(...prices), sample: listings.slice(0, 3) };
}

module.exports = { ebayActivePrices };

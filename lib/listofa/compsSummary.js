// lib/listofa/compsSummary.js
// Comps for the Listofa tools, with NO paid source. Listofa AI's own comps (median / low / high sold price, fast-sale,
// recommended and high-profit price, sell-through) were AI estimates; confirmed eBay sold history needs Marketplace Insights
// approval, which Josh does not have. So this works from prices you already have: sold prices pasted in or pulled by the
// existing comps code (lib/liveMarket/soldCompsEngine.ts, lib/compsIntelligence.js), and says honestly how many it used.
// Pure and offline.

const num = (v) => {
  const n = typeof v === "string" ? parseFloat(v.replace(/[$,\s]/g, "")) : Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
};
const money = (n) => Math.round((n + Number.EPSILON) * 100) / 100;

function percentile(sorted, p) {
  if (!sorted.length) return null;
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx), hi = Math.ceil(idx);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

// comps: array of prices or { price } objects. activeCount: how many are listed now (optional, for sell-through).
function summarizeComps(comps, { activeCount } = {}) {
  const prices = (Array.isArray(comps) ? comps : [])
    .map((c) => num(c && typeof c === "object" ? c.price : c)).filter((n) => n !== null).sort((a, b) => a - b);
  if (!prices.length) {
    return { ok: false, count: 0, provenance: "none", note: "No sold prices were given, so there is nothing to price from. Paste 3 or more sold prices." };
  }
  const median = percentile(prices, 0.5);
  const low = prices[0], high = prices[prices.length - 1];
  const active = num(activeCount);
  const sellThrough = active !== null ? Math.round((prices.length / (prices.length + active)) * 100) : null;
  const confidence = prices.length >= 10 ? "good" : prices.length >= 4 ? "fair" : "thin";
  return {
    ok: true,
    count: prices.length,
    provenance: "seller_supplied_sold_prices",     // never "confirmed marketplace data"
    confidence,
    lowSoldComp: money(low),
    medianSoldComp: money(median),
    highSoldComp: money(high),
    fastSalePrice: money(percentile(prices, 0.25)),      // sells inside a few days: the lower quarter
    recommendedPrice: money(median),
    highProfitPrice: money(percentile(prices, 0.75)),    // for a patient seller: the upper quarter
    sellThroughPercent: sellThrough,
    note: `${prices.length} sold price${prices.length === 1 ? "" : "s"} supplied (${confidence} confidence). ` +
      (sellThrough === null ? "Give the number of active listings to get a sell-through rate." : `Sell-through ${sellThrough}% from ${prices.length} sold vs ${active} active.`),
  };
}

module.exports = { summarizeComps, percentile };

// lib/research/score.js
// Profit and ranking for one candidate. Every money figure comes from lib/listofa/profitCalculator (Listofa's eBay fee rules:
// 13.25% + $0.30, 2% promoted ads, postage). Inputs that are ASSUMPTIONS are named in `assumptions` on every result.
const { ebayProfit, maxBuyPrice } = require("../listofa/profitCalculator");

const DEFAULTS = {
  ebayFactor: 0.9,        // assumption: an eBay sale lands at 90% of the Amazon price (used only when no eBay prices are available)
  postage: 6.5,           // assumption: Listofa's default postage per parcel
  promotedRate: 2,        // percent, Listofa default
  targetProfit: 5,        // dollars per sale wanted when working out a max buy price
  minSold: 50,            // sourcing hit must show at least this many orders
  minRating: 4.3,         // and at least this star rating
};

const money = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const median = (a) => { const s = [...a].sort((x, y) => x - y); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));

// Demand 0-100 from evidence that exists on the page. Amazon rank 1 = 100, rank 100 = about 33 (log curve).
function demandScore({ rank, reviews, trendHit, aliSold }) {
  const parts = [];
  let score = 0;
  if (Number.isFinite(rank)) { const v = clamp(100 - Math.log10(Math.max(1, rank)) * 33.5, 10, 100); score += v * 0.6; parts.push(`Amazon rank #${rank}`); }
  if (Number.isFinite(reviews) && reviews > 0) { score += clamp(Math.log10(reviews) * 12, 0, 50) * 0.4 * (Number.isFinite(rank) ? 1 : 2.5); parts.push(`${reviews.toLocaleString("en-US")} Amazon ratings`); }
  if (Number.isFinite(aliSold) && aliSold > 0) { score += clamp(Math.log10(aliSold) * 10, 0, 40) * 0.5; parts.push(`${aliSold.toLocaleString("en-US")}+ AliExpress orders`); }
  if (trendHit) { score += 10; parts.push(`Google Trends: "${trendHit.term}" ${trendHit.traffic || ""}`.trim()); }
  return { score: Math.round(clamp(score, 0, 100)), evidence: parts };
}

// Sell price: eBay active asking median when we have it, otherwise the labelled Amazon-based assumption.
function sellPrice({ amazonPrice, ebay, opts }) {
  if (ebay && ebay.ok) return { price: ebay.median, basis: `eBay active asking-price median of ${ebay.count} listings (asking, not sold)`, assumed: false };
  if (Number.isFinite(amazonPrice) && amazonPrice > 0) return { price: money(amazonPrice * opts.ebayFactor), basis: `ASSUMPTION: ${Math.round(opts.ebayFactor * 100)}% of the Amazon price $${amazonPrice.toFixed(2)}; check real eBay prices before buying`, assumed: true };
  return { price: null, basis: "no sell price found", assumed: true };
}

// Sourcing hits from AliExpress that count: same product words, enough orders, good rating.
function pickSourcing(hits, opts) {
  const good = (hits || []).filter((h) => Number.isFinite(h.sold) && h.sold >= opts.minSold && (h.rating || 0) >= opts.minRating).sort((a, b) => b.sold - a.sold);
  if (!good.length) return null;
  // Take the 5 best sellers, then drop price outliers (under half or over double the median): they are usually a different product.
  const five = good.slice(0, 5);
  const mid = median(five.map((t) => t.price));
  const top = five.filter((t) => t.price >= mid * 0.5 && t.price <= mid * 2).slice(0, 3);
  if (!top.length) return null;
  return { cost: money(median(top.map((t) => t.price))), low: money(Math.min(...top.map((t) => t.price))), top, best: top[0] };
}

function evaluate(c, optsIn = {}) {
  const opts = { ...DEFAULTS, ...optsIn };
  const sp = sellPrice({ amazonPrice: c.amazonPrice, ebay: c.ebay, opts });
  const out = { sellPrice: sp.price, sellPriceBasis: sp.basis, sellPriceAssumed: sp.assumed };
  const common = { listPrice: sp.price || 0, actualPostage: opts.postage, promotedRate: opts.promotedRate };
  if (c.sourcing && sp.price) {
    const shipNote = c.sourcing.best.freeShipping ? "free shipping shown on AliExpress" : "AliExpress shipping NOT included, check at checkout";
    const p = ebayProfit({ ...common, cogs: c.sourcing.cost });
    Object.assign(out, { cost: c.sourcing.cost, costBasis: `median of top ${c.sourcing.top.length} AliExpress listings by orders ("from" price, ${shipNote})`, profit: p, maxBuy: maxBuyPrice(common, opts.targetProfit) });
  } else if (sp.price) {
    Object.assign(out, { cost: null, costBasis: "no source price found automatically", maxBuy: maxBuyPrice(common, opts.targetProfit), profit: null });
  }
  return { ...out, opts };
}

// One number to sort by: demand x confidence, boosted by real profit per sale. Not a promise of sales.
function opportunity({ demand, profit, assumed, hasSourcing, brandRisk, brandNote, suspicious, noBuyPrice }) {
  let s = demand;
  if (profit && profit.profitable) s += clamp(profit.roiPercent, 0, 300) / 6 + clamp(profit.netProfit, 0, 30);
  else if (profit) s -= 40;
  if (!hasSourcing) s -= 15;
  if (assumed) s -= 5;
  if (brandRisk) s -= 10;
  if (noBuyPrice) s -= 30;     // fees and postage eat the whole price: no buy price reaches the target profit
  if (brandNote) s -= 15;      // listed under a brand on Amazon: a look-alike could infringe
  if (suspicious) s -= 60;     // the source price is too good to be the same product
  return Math.round(s * 10) / 10;
}

module.exports = { DEFAULTS, demandScore, sellPrice, pickSourcing, evaluate, opportunity, median, money };

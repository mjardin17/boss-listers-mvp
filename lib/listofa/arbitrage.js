// lib/listofa/arbitrage.js
// Listofa's arbitrage research agent (src/components/ArbitrageResearchAgent.tsx, server.ts /api/gemini/arbitrage-research).
// RESEARCH ONLY: it ranks "buy cheap here, sell higher on eBay" ideas. It never buys, lists or contacts anyone.
//   evaluateArbitrage   free path: you give the source cost and sold prices you saw; it works out profit, ROI, score and a verdict
//   buildArbitragePrompt Listofa's prompt, for the existing AI step to propose ideas to check
//   normalizeOpportunity cleans one AI idea and RECOMPUTES every money number itself (an AI's maths is never trusted)
const { ebayProfit, DEFAULT_PROMOTED_RATE } = require("./profitCalculator");
const { summarizeComps } = require("./compsSummary");
const { EBAY_TITLE_MAX } = require("./listingWriter");

const money = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
const num = (v, d = 0) => { const n = Number(String(v == null ? "" : v).replace(/[$,\s]/g, "")); return Number.isFinite(n) && n >= 0 ? n : d; };
const VELOCITY = ["High", "Medium", "Seasonal"];
const VERO = ["Low", "Medium", "High"];
const SOURCE_PLATFORMS = ["All", "AliExpress", "Walmart Clearance", "Temu", "GoodwillFinds", "Target Clearance", "Wholesale"];

// 0-100: margin and ROI carry most of it, then speed of sale, minus brand risk.
function arbitrageScore({ marginPercent, roiPercent, salesVelocity, veroRisk }) {
  let s = Math.min(40, Math.max(0, marginPercent) * 1.0) + Math.min(35, Math.max(0, roiPercent) * 0.35);
  s += { High: 25, Medium: 15, Seasonal: 8 }[salesVelocity] ?? 10;
  s -= { Low: 0, Medium: 10, High: 30 }[veroRisk] ?? 5;
  return Math.max(0, Math.min(100, Math.round(s)));
}

function verdict(p, { minMargin = 30, veroRisk = "Low" } = {}) {
  if (!p.profitable || p.marginPercent < 10) return "SKIP";
  if (veroRisk === "High") return "CHECK BRAND FIRST";
  if (p.marginPercent >= minMargin && p.roiPercent >= 50) return "WORTH A TEST BUY";
  return "THIN MARGIN";
}

// Free path. Everything comes from numbers you provide.
function evaluateArbitrage({ productName = "", sourcePrice, sourceShipping = 0, soldPrices, activeCount, postage = 6.5, promotedRate = DEFAULT_PROMOTED_RATE,
  minMargin = 30, veroRisk = "Low" } = {}) {
  const comps = summarizeComps(soldPrices, { activeCount });
  if (!comps.ok) return { ok: false, error: comps.note, comps };
  const cost = num(sourcePrice) + num(sourceShipping);
  const profit = ebayProfit({ listPrice: comps.recommendedPrice, cogs: cost, actualPostage: postage, promotedRate });
  const salesVelocity = comps.sellThroughPercent === null ? "Medium" : comps.sellThroughPercent >= 60 ? "High" : comps.sellThroughPercent >= 30 ? "Medium" : "Seasonal";
  const risk = VERO.includes(veroRisk) ? veroRisk : "Low";
  return { ok: true, productName: String(productName).slice(0, 120), provenance: "seller_supplied_numbers", sourceCost: money(cost),
    resalePrice: comps.recommendedPrice, comps, profit, salesVelocity, veroRisk: risk,
    arbitrageScore: arbitrageScore({ marginPercent: profit.marginPercent, roiPercent: profit.roiPercent, salesVelocity, veroRisk: risk }),
    verdict: verdict(profit, { minMargin, veroRisk: risk }), meetsMinMargin: profit.marginPercent >= minMargin };
}

function buildArbitragePrompt({ niche = "Trending Consumer Electronics", minMargin = 30, sourcePlatform = "All" } = {}) {
  const plat = SOURCE_PLATFORMS.includes(sourcePlatform) ? sourcePlatform : "All";
  return `You are an e-commerce retail arbitrage research agent. Find price gaps where a product can be bought cheaply at AliExpress, Walmart Clearance, Temu, GoodwillFinds, Target Clearance or wholesale and resold for more on eBay or Mercari.
Target niche: "${String(niche).slice(0, 120)}". Minimum margin: ${num(minMargin, 30)}%. Preferred source: ${plat}.
These are IDEAS TO CHECK, not facts: use only what you genuinely know, make no claim about live prices, and do not invent URLs.
Return one JSON object {"opportunities": [ ...5 items... ]}. Each item has: id, productName, category, sourceSite, sourcePrice (USD number), sourceShipping (USD number), sourceUrlNote (a search phrase to look it up), ebayResalePrice (conservative USD number), shippingToBuyer (USD number), salesVelocity ("High"|"Medium"|"Seasonal"), veroRisk ("Low"|"Medium"|"High"), fulfillmentMethod ("Direct Dropship"|"Retail Arbitrage"|"Quick Turnaround"), recommendation (2 sentences on listing and fulfilling it safely), suggestedEbayTitle (under ${EBAY_TITLE_MAX} characters).`;
}

function normalizeOpportunity(raw, { minMargin = 30 } = {}) {
  const r = raw && typeof raw === "object" ? raw : {};
  const sourcePrice = num(r.sourcePrice), sourceShipping = num(r.sourceShipping), resale = num(r.ebayResalePrice);
  const profit = ebayProfit({ listPrice: resale, cogs: sourcePrice + sourceShipping, actualPostage: num(r.shippingToBuyer, 6.5), promotedRate: 0 });
  const salesVelocity = VELOCITY.includes(r.salesVelocity) ? r.salesVelocity : "Medium";
  const veroRisk = VERO.includes(r.veroRisk) ? r.veroRisk : "Medium";
  const clip = (v, n) => String(v == null ? "" : v).replace(/\s+/g, " ").trim().slice(0, n);
  return {
    id: clip(r.id, 40), productName: clip(r.productName, 140), category: clip(r.category, 100), sourceSite: clip(r.sourceSite, 80),
    sourcePrice: money(sourcePrice), sourceShipping: money(sourceShipping), sourceUrlNote: clip(r.sourceUrlNote, 160),   // a search phrase only; no links are followed
    ebayResalePrice: money(resale), ebayFees: profit.finalValueFee, shippingToBuyer: profit.postage, netProfit: profit.netProfit,
    roiPercentage: profit.roiPercent, marginPercentage: profit.marginPercent, salesVelocity, veroRisk,
    fulfillmentMethod: clip(r.fulfillmentMethod, 40), recommendation: clip(r.recommendation, 400),
    suggestedEbayTitle: clip(r.suggestedEbayTitle, EBAY_TITLE_MAX), meetsMinMargin: profit.marginPercent >= minMargin,
    arbitrageScore: arbitrageScore({ marginPercent: profit.marginPercent, roiPercent: profit.roiPercent, salesVelocity, veroRisk }),
    verdict: verdict(profit, { minMargin, veroRisk }), provenance: "estimated_inferred_ai" };
}

function normalizeOpportunities(answer, opts) {
  const list = Array.isArray(answer) ? answer : (answer && Array.isArray(answer.opportunities) ? answer.opportunities : []);
  return list.slice(0, 10).map((o) => normalizeOpportunity(o, opts)).filter((o) => o.productName && o.ebayResalePrice > 0)
    .sort((a, b) => b.arbitrageScore - a.arbitrageScore);
}

module.exports = { evaluateArbitrage, buildArbitragePrompt, normalizeOpportunity, normalizeOpportunities, arbitrageScore, SOURCE_PLATFORMS };

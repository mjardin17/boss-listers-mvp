// lib/listofa/sourcing.js
// Listofa's Temu and Alibaba sold-data scanners (src/components/TemuSoldArbitrageScanner.tsx, AlibabaArbitrageScanner.tsx and
// server.ts /api/gemini/temu-sold-search and alibaba-sold-search). RESEARCH ONLY: nothing is ordered or sent to a supplier.
// Both scanners judge a sourcing idea by ACTUAL eBay sold data, never asking prices:
//   sell-through % = 90-day sold units / active listings x 100        (Listofa's formula)
//   eBay fee       = 13.25% + $0.30, optional 2% promoted ad, then postage and landed cost
// The waterfall is calculated here from numbers you supply; an AI answer is only used for the qualitative parts.
const { EBAY_FVF_RATE, EBAY_FVF_FIXED } = require("./profitCalculator");
const { summarizeComps } = require("./compsSummary");
const { EBAY_TITLE_MAX } = require("./listingWriter");

const money = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
const num = (v, d = 0) => { const n = Number(String(v == null ? "" : v).replace(/[$,\s]/g, "")); return Number.isFinite(n) && n >= 0 ? n : d; };
const clip = (v, n) => String(v == null ? "" : v).replace(/\s+/g, " ").trim().slice(0, n);

const TEMU_FACTS = {
  packagingAlert: "Temu parcels arrive in bright orange branded poly bags. Shipped straight to a buyer they cause 'not as described' and feedback problems, so order a few to your own address first and repack.",
  shippingWindow: "Temu: roughly 7 to 12 days. eBay buyers expect 3 to 5 days.",
};
// Alibaba tier boundaries from Listofa: 1-9 sample, 10-49 micro-batch, 50-199 wholesale, 200+ bulk.
const TIERS = [[200, "bulkUnitPrice"], [50, "wholesaleUnitPrice"], [10, "microBatchUnitPrice"], [1, "sampleUnitPrice"]];
// Freight per kg when you did not get a quote. ASSUMPTIONS, labelled as such in the result; replace with a real quote.
const FREIGHT_PER_KG = { air: 7.0, sea: 1.5 };

function sellThrough(unitsSold90, activeCount) {
  const u = num(unitsSold90), a = num(activeCount);
  return a > 0 ? Math.round((u / a) * 1000) / 10 : null;
}
function demandLabel(str) {
  if (str === null) return "Unknown";
  return str >= 100 ? "Viral High Velocity" : str >= 50 ? "Strong & Steady" : str >= 25 ? "Moderate" : "Slow Moving / Saturated";
}

// The eBay price at which profit is exactly zero for a given all-in cost and postage.
function breakEvenPrice(allInCost, postage, promotedRate = 0) {
  const keep = 1 - EBAY_FVF_RATE / 100 - num(promotedRate) / 100;
  return keep > 0 ? money((num(allInCost) + num(postage) + EBAY_FVF_FIXED) / keep) : null;
}

function waterfall({ price, landedCost, postage, promotedRate, units = 1 }) {
  const fee = price * (EBAY_FVF_RATE / 100) + EBAY_FVF_FIXED;
  const promo = price * (promotedRate / 100);
  const net = price - fee - promo - postage - landedCost;
  return { grossEbayPrice: money(price), ebayFinalValueFee: money(fee), promotedAdFee: money(promo), postage: money(postage), landedCost: money(landedCost),
    netClearedProfit: money(net), roiPct: landedCost + postage > 0 ? money((net / (landedCost + postage)) * 100) : 0,
    marginPct: price > 0 ? money((net / price) * 100) : 0, breakEvenMinimumPrice: breakEvenPrice(landedCost, postage, promotedRate),
    batchTotalInvestment: money(landedCost * units), batchTotalNetProfit: money(net * units) };
}

function judge(w, str, veroRisk) {
  if (w.netClearedProfit <= 0) return "DO NOT ARBITRAGE";
  if (str !== null && str < 20) return "DO NOT ARBITRAGE";
  if (veroRisk === "High") return "DO NOT ARBITRAGE";
  if (w.marginPct >= 30 && w.roiPct >= 60 && str !== null && str >= 40 && veroRisk !== "Medium") return "STRONG BUY / WINNER";
  return "PROFITABLE WITH CAUTION";
}
function why(v, w, str) {
  if (v === "STRONG BUY / WINNER") return `Margin ${w.marginPct}%, ROI ${w.roiPct}% and sell-through ${str}% all clear the bar.`;
  if (v === "DO NOT ARBITRAGE") return w.netClearedProfit <= 0 ? `Loses $${Math.abs(w.netClearedProfit).toFixed(2)} a unit after fees and postage.` : str !== null && str < 20 ? `Sell-through is only ${str}%: too many listings for the sales.` : "High brand (VeRO) risk.";
  return `Profit $${w.netClearedProfit.toFixed(2)} a unit (${w.marginPct}% margin) but ${str === null ? "sell-through is unknown" : `sell-through ${str}%`} or risk is not strong enough for a full buy.`;
}

function soldBlock(soldPrices, medianSold, unitsSold90, activeCount) {
  const comps = summarizeComps(soldPrices, { activeCount });
  const price = comps.ok ? comps.recommendedPrice : num(medianSold);
  const units = num(unitsSold90, comps.ok ? comps.count : 0);
  return { comps, price, str: sellThrough(units, activeCount), units, provenance: comps.ok ? "seller_supplied_sold_prices" : (price ? "seller_supplied_median" : "none") };
}

// Temu: you give the Temu price and what you saw sell on eBay.
function evaluateTemu({ productName = "", temuPrice, temuShipping = 0, soldPrices, medianSold, unitsSold90, activeCount, postage = 5, promotedRate = 2, veroRisk = "Low" } = {}) {
  const sold = soldBlock(soldPrices, medianSold, unitsSold90, activeCount);
  if (!sold.price) return { ok: false, error: "Give 3 or more eBay SOLD prices (or a median sold price). Asking prices do not count." };
  const cost = num(temuPrice) + num(temuShipping);
  const w = waterfall({ price: sold.price, landedCost: cost, postage: num(postage), promotedRate: num(promotedRate) });
  const verdictText = judge(w, sold.str, veroRisk);
  const microBatch = sold.str !== null && sold.str >= 40 && w.netClearedProfit > 0;
  return { ok: true, productName: clip(productName, 140), provenance: sold.provenance, temuTotalCost: money(cost), ebaySoldMetrics: { medianSoldPrice: sold.price,
      unitsSold90Days: sold.units, activeCompetitorsCount: num(activeCount), sellThroughRatePct: sold.str, salesPerDay: money(sold.units / 90), demandVelocity: demandLabel(sold.str),
      confidence: sold.comps.ok ? sold.comps.confidence : "thin" },
    financialWaterfall: w, fulfillmentAudit: { temuPackagingAlert: TEMU_FACTS.packagingAlert, shippingWindowDays: TEMU_FACTS.shippingWindow,
      recommendedInventoryModel: microBatch ? "Micro-Batch Wholesale (Buy 5-15 to home)" : "Avoid - High INAD Risk", veroRiskLevel: veroRisk, verdict: verdictText, verdictExplanation: why(verdictText, w, sold.str) } };
}

function alibabaUnitPrice(tiers, qty, fallback) {
  const t = tiers || {};
  for (const [min, key] of TIERS) if (qty >= min && num(t[key]) > 0) return num(t[key]);
  return num(fallback);
}

// Alibaba: factory unit price (or tier prices), freight (a quote, or weight x an assumed rate), duty, batch size.
function evaluateAlibaba({ productName = "", factoryUnitPrice, pricingTiers, orderQuantity = 20, shippingPreference = "air", unitWeightKg = 0, freightPerUnit, dutyPct = 0,
  soldPrices, medianSold, unitsSold90, activeCount, postage = 5, promotedRate = 2, veroRisk = "Low" } = {}) {
  const sold = soldBlock(soldPrices, medianSold, unitsSold90, activeCount);
  if (!sold.price) return { ok: false, error: "Give 3 or more eBay SOLD prices (or a median sold price). Asking prices do not count." };
  const qty = Math.max(1, Math.floor(num(orderQuantity, 20)));
  const mode = shippingPreference === "sea" ? "sea" : "air";
  const factory = alibabaUnitPrice(pricingTiers, qty, factoryUnitPrice);
  if (!factory) return { ok: false, error: "Give the factory unit price (or tier prices)." };
  const quoted = freightPerUnit !== undefined && freightPerUnit !== null && freightPerUnit !== "";
  const freight = quoted ? num(freightPerUnit) : money(num(unitWeightKg) * FREIGHT_PER_KG[mode]);
  const landed = money(factory + freight + factory * (num(dutyPct) / 100));
  const w = waterfall({ price: sold.price, landedCost: landed, postage: num(postage), promotedRate: num(promotedRate), units: qty });
  const verdictText = judge(w, sold.str, veroRisk);
  const verdictAlibaba = verdictText === "STRONG BUY / WINNER" ? "STRONG BUY / WINNER" : verdictText === "DO NOT ARBITRAGE" ? "DO NOT SOURCING" : "FEASIBLE WITH SAMPLE";
  return { ok: true, productName: clip(productName, 140), provenance: sold.provenance, unitPriceUsed: factory, orderQuantity: qty, freightMode: mode,
    freightPerUnit: freight, freightIsAssumption: !quoted, assumedFreightRatePerKg: quoted ? null : FREIGHT_PER_KG[mode], totalLandedCogsPerUnit: landed,
    ebaySoldMetrics: { medianSoldPrice: sold.price, unitsSold90Days: sold.units, activeCompetitorsCount: num(activeCount), sellThroughRatePct: sold.str,
      salesPerDay: money(sold.units / 90), demandVelocity: demandLabel(sold.str) }, financialWaterfall: w,
    fulfillmentAudit: { packagingType: "Neutral brown or white boxes (custom packaging costs extra and needs a larger order)", veroRiskLevel: veroRisk,
      verdict: verdictAlibaba, verdictExplanation: why(verdictText, w, sold.str),
      actionChecklist: ["Order a sample (1 to 9 units) before a batch.", "Ask for Trade Assurance and check the supplier's years and ratings.", "Ask for safety certificates (CE, FCC, RoHS) where they apply.",
        "Check the design and brand for patent or trademark problems (use the VeRO check).", "Get a freight quote; the rate used here is only an assumption unless you gave one."] } };
}

function buildTemuPrompt({ query = "", temuUrl = "", estimatedTemuPrice, category = "" } = {}) {
  return `You are an e-commerce analyst for Temu-to-eBay sourcing. Product: "${clip(query, 140)}". Temu link or context: "${clip(temuUrl, 200)}". Temu price: ${estimatedTemuPrice ? `$${num(estimatedTemuPrice)}` : "unknown"}. Category: "${clip(category, 80)}".
Judge by ACTUAL completed eBay sales over 90 days, never asking prices. Cover Temu's orange branded packaging, the 7 to 12 day delivery against eBay's 3 to 5 day expectation, micro-batch versus direct dropship, and VeRO and knock-off risk.
Say plainly when you do not know a number; never invent sold data. Return one JSON object: {"productName": string, "category": string, "temuPrice": number, "temuShipping": number, "suggestedEbayListing": {"seoTitle": string (under ${EBAY_TITLE_MAX} characters), "itemSpecifics": object, "descriptionSummary": string}, "inadReturnRiskLevel": "Low"|"Moderate"|"High Return Risk", "inadRiskNotes": string, "veroRiskLevel": "Low"|"Medium"|"High"}`;
}
function buildAlibabaPrompt({ query = "", alibabaUrl = "", estimatedCost, category = "", orderQuantity = 20, shippingPreference = "air" } = {}) {
  return `You are a supply chain and e-commerce analyst for Alibaba factory wholesale to eBay retail. Product: "${clip(query, 140)}". Alibaba link or context: "${clip(alibabaUrl, 200)}". Factory cost: ${estimatedCost ? `$${num(estimatedCost)}` : "unknown"}. Category: "${clip(category, 80)}". Batch: ${Math.floor(num(orderQuantity, 20))} units. Freight: ${shippingPreference === "sea" ? "sea" : "air"}.
Cover tier pricing (1-9 sample, 10-49 micro-batch, 50-199 wholesale, 200+ bulk), landed cost with freight and duty, supplier checks (Trade Assurance, verified manufacturer, certifications) and patent or trademark risk. Do not invent supplier names or sold data.
Return one JSON object: {"productName": string, "category": string, "pricingTiers": {"sampleUnitPrice": number, "microBatchUnitPrice": number, "wholesaleUnitPrice": number, "bulkUnitPrice": number, "standardMoq": number}, "unitWeightKg": number, "customsDutyPct": number, "certifications": string[], "veroRiskLevel": "Low"|"Medium"|"High", "suggestedEbayListing": {"seoTitle": string (under ${EBAY_TITLE_MAX} characters), "itemSpecifics": object, "descriptionSummary": string}}`;
}

// Keep only the safe, qualitative parts of an AI answer (all money maths is recomputed by evaluateTemu / evaluateAlibaba).
function pickAiExtras(a, kind) {
  const o = a && typeof a === "object" ? a : {};
  const l = o.suggestedEbayListing && typeof o.suggestedEbayListing === "object" ? o.suggestedEbayListing : {};
  const out = { suggestedEbayListing: { seoTitle: clip(l.seoTitle, EBAY_TITLE_MAX), descriptionSummary: clip(l.descriptionSummary, 600) }, veroRisk: ["Low", "Medium", "High"].includes(o.veroRiskLevel) ? o.veroRiskLevel : undefined, provenance: "estimated_inferred_ai" };
  if (kind === "temu") { out.temuPrice = num(o.temuPrice); out.temuShipping = num(o.temuShipping); out.inadRiskNotes = clip(o.inadRiskNotes, 400); }
  else { out.pricingTiers = o.pricingTiers && typeof o.pricingTiers === "object" ? Object.fromEntries(["sampleUnitPrice", "microBatchUnitPrice", "wholesaleUnitPrice", "bulkUnitPrice", "standardMoq"].map((k) => [k, num(o.pricingTiers[k])])) : undefined; out.unitWeightKg = num(o.unitWeightKg); out.dutyPct = num(o.customsDutyPct); out.certifications = Array.isArray(o.certifications) ? o.certifications.map((c) => clip(c, 40)).slice(0, 8) : []; }
  return out;
}

module.exports = { evaluateTemu, evaluateAlibaba, buildTemuPrompt, buildAlibabaPrompt, pickAiExtras, sellThrough, breakEvenPrice, alibabaUnitPrice, FREIGHT_PER_KG };

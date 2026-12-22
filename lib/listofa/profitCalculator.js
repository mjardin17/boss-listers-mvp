// lib/listofa/profitCalculator.js
// Ported from Listofa AI (github.com/mjardin17/Ebay-amazon-app, src/components/ProfitCalculator.tsx): the same eBay maths,
// moved out of the React component so the server and tests can use it. Pure and offline; it posts nothing.
//   eBay fee    = (price + shipping charged) x 13.25% + $0.30      (Listofa's standard final value fee)
//   promoted ad = price x promoted rate (2% default)
//   net profit  = gross - fees - actual postage - cost of goods
// The Amazon branch uses the fields Listofa's listing analysis returns for FBA: referral fee % and the FBA pick-and-pack fee.

const EBAY_FVF_RATE = 13.25;       // percent
const EBAY_FVF_FIXED = 0.3;        // dollars per order
const DEFAULT_PROMOTED_RATE = 2.0; // percent
const DEFAULT_POSTAGE = 6.5;
const AMAZON_REFERRAL_RATE = 15;   // percent, Listofa's default when none is given

const money = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const num = (v, d = 0) => {
  const n = typeof v === "string" ? parseFloat(v.replace(/[$,\s]/g, "")) : Number(v);
  return Number.isFinite(n) && n >= 0 ? n : d;
};

function finish({ gross, fees, postage, cogs, extra }) {
  const netRevenue = gross - fees - postage;
  const netProfit = netRevenue - cogs;
  const invested = cogs + postage;
  return {
    grossBuyerPaid: money(gross),
    totalFees: money(fees),
    postage: money(postage),
    cogs: money(cogs),
    netProfit: money(netProfit),
    marginPercent: gross > 0 ? money((netProfit / gross) * 100) : 0,   // from unrounded profit, like Listofa
    roiPercent: invested > 0 ? money((netProfit / invested) * 100) : 0,
    profitable: netProfit > 0,
    ...extra,
  };
}

function ebayProfit(input = {}) {
  const listPrice = num(input.listPrice);
  const shippingCharged = num(input.shippingCharged, 0);       // 0 = free shipping to the buyer
  const postage = num(input.actualPostage, DEFAULT_POSTAGE);
  const cogs = num(input.cogs, 0);
  const promotedRate = num(input.promotedRate, DEFAULT_PROMOTED_RATE);
  const gross = listPrice + shippingCharged;
  const finalValueFee = gross * (EBAY_FVF_RATE / 100) + EBAY_FVF_FIXED;
  const promotedAdFee = listPrice * (promotedRate / 100);
  return finish({
    gross, fees: finalValueFee + promotedAdFee, postage, cogs,
    extra: { marketplace: "ebay", finalValueFee: money(finalValueFee), promotedAdFee: money(promotedAdFee), promotedRate },
  });
}

// Amazon FBA: the buyer pays the list price; Amazon takes the referral fee and the FBA fee. Postage here is what it costs to
// ship the unit to Amazon (inbound), 0 for FBM sellers who should use ebayProfit-style postage instead.
function amazonProfit(input = {}) {
  const listPrice = num(input.listPrice);
  const cogs = num(input.cogs, 0);
  const referralRate = num(input.referralRate, AMAZON_REFERRAL_RATE);
  const fbaFee = num(input.fbaFee, 0);
  const inbound = num(input.inboundShipping, 0);
  const referralFee = listPrice * (referralRate / 100);
  return finish({
    gross: listPrice, fees: referralFee + fbaFee, postage: inbound, cogs,
    extra: { marketplace: "amazon", referralFee: money(referralFee), referralRate, fbaFee: money(fbaFee) },
  });
}

function calculateProfit(input = {}) {
  return String(input.marketplace || "ebay").toLowerCase() === "amazon" ? amazonProfit(input) : ebayProfit(input);
}

// The highest price you can pay for an item and still keep targetProfit on an eBay sale at listPrice.
function maxBuyPrice(input = {}, targetProfit = 5) {
  const zero = ebayProfit({ ...input, cogs: 0 });
  return Math.max(0, money(zero.netProfit - num(targetProfit, 0)));
}

module.exports = { ebayProfit, amazonProfit, calculateProfit, maxBuyPrice, EBAY_FVF_RATE, EBAY_FVF_FIXED, DEFAULT_PROMOTED_RATE };

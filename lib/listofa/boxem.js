// lib/listofa/boxem.js
// Listofa's Boxem ungating research (src/components/BoxemUngatingEngine.tsx + src/data/boxemUngatingData.ts), as a lookup.
// RESEARCH ONLY. Listofa's screen had "auto-ungate" buttons; here nothing is ever sent to Amazon, nothing is bought and
// nobody is contacted. You get the notes (which brands are said to open easily, what invoice route works, which distributors are
// vetted) and the FBA maths, and you do the Seller Central step yourself.
const data = require("./boxemBrands.json");

const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const money = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
const num = (v, d = 0) => { const n = Number(String(v == null ? "" : v).replace(/[$,\s]/g, "")); return Number.isFinite(n) && n >= 0 ? n : d; };

const NOTE = data.note;

function listBrands({ category, autoOnly } = {}) {
  return data.brands
    .filter((b) => (!category || norm(b.category) === norm(category)) && (!autoOnly || b.autoUngateEligible))
    .sort((a, b) => b.autoUngateProbability - a.autoUngateProbability || a.difficultyScore - b.difficultyScore);
}

function categories() { return [...new Set(data.brands.map((b) => b.category))]; }

function findBrand(query) {
  const q = norm(query);
  if (!q) return null;
  return data.brands.find((b) => norm(b.brand) === q) || data.brands.find((b) => norm(b.brand).includes(q) || q.includes(norm(b.brand))) || null;
}

function distributorsFor(category) {
  const c = norm(category);
  return data.distributors.filter((d) => d.categories.some((x) => norm(x).includes(c) || c.includes(norm(x))));
}

// What to do to get ungated for a brand, from Listofa's notes. Unknown brands get the generic invoice route, honestly labelled.
function ungatePlan(brandQuery) {
  const brand = findBrand(brandQuery);
  if (!brand) {
    return { ok: true, known: false, brand: String(brandQuery || "").trim(), note: NOTE,
      steps: ["This brand is not in Listofa's notes. Open Seller Central > Add a Product, search the brand and see whether it says Apply to sell.",
        "If it is gated, the usual route is an invoice for 10 or more units from the brand or an authorized distributor, dated within 365 days, with your business name and address.",
        "Nothing is submitted for you."],
      distributors: [] };
  }
  const dists = distributorsFor(brand.category);
  return { ok: true, known: true, brand: brand.brand, category: brand.category, subCategory: brand.subCategory,
    autoUngateEligible: brand.autoUngateEligible, approvalOddsPercent: brand.autoUngateProbability, difficulty: brand.difficultyScore,
    invoiceRequired: brand.invoiceRequired, status: brand.status, sampleAsin: brand.sampleAsin,
    tips: brand.ungateTips, distributors: dists.map((d) => ({ name: d.name, website: d.website, moq: d.moq, steps: d.steps })),
    note: NOTE, provenance: "listofa_research_notes_unverified" };
}

// Amazon FBA unit economics, the maths Listofa's ASIN lookup used: net payout = buy box - FBA fee - referral fee.
// Without a known FBA fee it uses Listofa's fallback guess (3.50 + 4% of price, at most 5.50 on top) and says so.
function fbaEconomics({ buyBoxPrice, fbaFee, referralRate = 15, cogs = 0, inboundShipping = 0 } = {}) {
  const price = num(buyBoxPrice);
  const feeKnown = fbaFee !== undefined && fbaFee !== null && fbaFee !== "";
  const fba = feeKnown ? num(fbaFee) : money(3.5 + Math.min(price * 0.04, 5.5));
  const referral = money(price * (num(referralRate, 15) / 100));
  const netPayout = money(price - fba - referral);
  const profit = money(netPayout - num(cogs) - num(inboundShipping));
  const invested = num(cogs) + num(inboundShipping);
  return { buyBoxPrice: money(price), fbaFee: fba, fbaFeeEstimated: !feeKnown, referralFee: referral, netPayout, cogs: money(num(cogs)),
    inboundShipping: money(num(inboundShipping)), netProfit: profit, marginPercent: price > 0 ? money((profit / price) * 100) : 0,
    roiPercent: invested > 0 ? money((profit / invested) * 100) : 0, profitable: profit > 0 };
}

module.exports = { listBrands, categories, findBrand, ungatePlan, fbaEconomics, distributorsFor, NOTE };

// lib/research/cardTeam.js
// Card value team: for one identified card, price Raw, PSA 10, PSA 9 and PSA 8 separately from eBay's official
// Browse API (free app token). Each tier only counts listings whose title matches this exact card AND that grade
// (lib/cardPricingEbay.js rules: raw never mixed with graded, one grade never swapped for another).
// These are ACTIVE ASKING prices, not sold prices; every tier links to the eBay search it came from.
const { getCardValuation, buildSearchQuery } = require("../cardPricingEbay");
const { ebayAccess } = require("../dropship/sources");

const TIERS = [
  { label: "Raw (ungraded)", fields: { graded: false } },
  { label: "PSA 10", fields: { graded: true, gradingCompany: "PSA", grade: "10" } },
  { label: "PSA 9", fields: { graded: true, gradingCompany: "PSA", grade: "9" } },
  { label: "PSA 8", fields: { graded: true, gradingCompany: "PSA", grade: "8" } },
];

const searchLink = (q) => `https://www.ebay.com/sch/i.html?_nkw=${encodeURIComponent(q)}`;
const soldLink = (q) => `${searchLink(q)}&LH_Sold=1&LH_Complete=1`;
// Second source: PriceCharting lists real completed sales by grade for the same card.
const pcLink = (q) => `https://www.pricecharting.com/search-products?type=prices&q=${encodeURIComponent(q)}`;

async function runCardTeam(card, { env = process.env, fetchImpl = fetch, now = Date.now() } = {}) {
  const base = { player: card.player || "", set: card.set || "", cardNumber: card.cardNumber || "", parallel: card.parallel || "", year: card.year || "", autograph: Boolean(card.autograph) };
  if (!base.player && !base.set && !base.cardNumber) return { ok: false, error: "Scan or type the card first (player or name, set, and number)." };
  const access = await ebayAccess(env, fetchImpl);
  if (!access.token) return { ok: false, error: `eBay prices are not connected: ${access.reason || "no token"}` };
  const tiers = [];
  for (const t of TIERS) {
    const fields = { ...base, ...t.fields };
    const q = buildSearchQuery(fields);
    const v = await getCardValuation({ fields, apiToken: access.token, fetchImpl });
    const found = v.status !== "INSUFFICIENT_EVIDENCE" && Number.isFinite(v.market);
    tiers.push({
      label: t.label,
      found,
      low: found ? v.low : null, median: found ? v.market : null, high: found ? v.high : null,
      listings: found && v.matchedListing ? v.matchedListing.corroboratingListings : 0,
      samples: found ? v.samples || [] : [],
      note: found ? null : v.explanation || v.reason || "No matching listings for this grade.",
      source: searchLink(q), soldCheck: soldLink(q), priceCharting: pcLink(q),
    });
  }
  const raw = tiers[0], psa10 = tiers[1];
  const notes = [];
  if (raw.found && psa10.found) notes.push(`PSA 10 asks about ${(psa10.median / raw.median).toFixed(1)}x the raw price (${psa10.median} vs ${raw.median} USD). Grading costs money and not every card gets a 10.`);
  if (tiers.some((t) => t.found && t.listings < 3)) notes.push("Some grades have fewer than 3 matching listings, so those numbers are thin.");
  notes.push("These are current asking prices. Tap \"sold\" on any row to see what really sold on eBay.");
  return { ok: true, label: "Paper research only. Asking prices from eBay, not sold prices, and not financial advice.", card: base, at: new Date(now).toISOString(), tiers, notes };
}

module.exports = { runCardTeam, TIERS };

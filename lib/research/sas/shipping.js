// lib/research/sas/shipping.js
// What it costs Josh to post one parcel himself (FBM, eBay): USPS Ground Advantage commercial prices by weight and zone
// (tables/usps-ground-advantage.json, copied from usps.com's published price list). The zone is a setting: from New Bedford, MA
// most of the US is zone 4 to 8.
const usps = require("./tables/usps-ground-advantage.json");

function uspsGroundAdvantage({ weightOz, zone = 5 } = {}) {
  const w = Number(weightOz);
  if (!Number.isFinite(w) || w <= 0) return { ok: false, reason: "no weight" };
  const z = Math.min(9, Math.max(1, Math.round(Number(zone) || 5)));
  const row = usps.rows.find((r) => w <= r.maxOz);
  if (!row) return { ok: false, reason: "over 70 lb: Ground Advantage does not take it" };
  return { ok: true, price: row.prices[z - 1], zone: z, row: row.maxOz, effective: usps.effective, sourceUrl: usps.sourceUrl };
}

module.exports = { uspsGroundAdvantage, usps };

// lib/research/sas/bsr.js
// Best Sellers Rank -> estimated units per month. Amazon does not publish unit sales, so this is an ESTIMATE from a documented table
// (tables/bsr-sales.json: Ecominsights, September 2026 data, four ranks per category). Between those ranks the curve is a straight
// line on a log-log scale. Where Amazon shows "2K+ bought in past month" on the page, that real floor is used when it is higher.
const table = require("./tables/bsr-sales.json");

function resolveCategory(name) {
  const n = String(name || "").trim();
  if (!n) return { key: null, why: "no category on the page" };
  if (table.categories[n]) return { key: n };
  if (Object.prototype.hasOwnProperty.call(table.aliases, n)) {
    const k = table.aliases[n];
    return k ? { key: k } : { key: null, why: `the table has no curve for ${n}` };
  }
  const lower = n.toLowerCase();
  const hit = Object.keys(table.categories).find((c) => c.toLowerCase() === lower);
  return hit ? { key: hit } : { key: null, why: `the table has no curve for ${n}` };
}

function interpolate(rank, units, rough) {
  const ranks = table.ranks;
  const lx = Math.log(Math.max(1, rank));
  const ly = units.map((u) => Math.log(Math.max(u, 0.01)));
  const lr = ranks.map((r) => Math.log(r));
  let i = 0;
  if (rank <= ranks[0]) i = 0;
  else if (rank >= ranks[ranks.length - 1]) i = ranks.length - 2;
  else { while (rank > ranks[i + 1]) i++; }
  const slope = (ly[i + 1] - ly[i]) / (lr[i + 1] - lr[i]);
  const est = Math.exp(ly[i] + slope * (lx - lr[i]));
  const outside = rank < ranks[0] || rank > ranks[ranks.length - 1];
  const nearRough = rough[i] || rough[i + 1] || outside;
  return { monthly: est, rough: Boolean(nearRough), outside };
}

function estimateMonthlySales({ rank, category, boughtPastMonth = null } = {}) {
  const base = { source: table.source, sourceUrl: table.sourceUrl, label: "ESTIMATE" };
  const notes = [];
  const r = Number(rank);
  let est = null;
  if (Number.isFinite(r) && r >= 1) {
    const { key, why } = resolveCategory(category);
    if (key) {
      const row = table.categories[key];
      const x = interpolate(r, row.units, row.rough);
      est = {
        monthly: x.monthly,
        low: x.monthly * table.rangeFactor.low,
        high: x.monthly * table.rangeFactor.high,
        rough: x.rough, tableCategory: key, basis: "rank-table",
      };
      if (x.outside) notes.push("This rank is outside the table's four anchor ranks (100 to 100,000), so the curve is extended: rougher.");
      else if (x.rough) notes.push("A nearby table value was extrapolated by its source: rougher.");
    } else notes.push(`No rank-to-sales curve for this category: ${why}.`);
  } else notes.push("No Best Sellers Rank on the page (new listing, or a category that has no rank).");

  const badge = Number.isFinite(Number(boughtPastMonth)) && Number(boughtPastMonth) > 0 ? Number(boughtPastMonth) : null;
  if (!est && !badge) return { ok: false, ...base, reason: notes.join(" "), notes };

  let basis = est ? est.basis : "amazon-badge";
  let monthly = est ? est.monthly : badge;
  let low = est ? est.low : badge;
  let high = est ? est.high : badge * 2;
  if (badge) {
    if (!est) notes.push(`Using Amazon's own "${badge.toLocaleString("en-US")}+ bought in past month" badge as a floor.`);
    else if (badge > monthly) {
      monthly = badge; low = Math.max(low, badge); high = Math.max(high, badge * 2); basis = "amazon-badge";
      notes.push(`Amazon's own "${badge.toLocaleString("en-US")}+ bought in past month" badge is higher than the table, so the badge is used as the floor.`);
    } else notes.push(`Amazon's "${badge.toLocaleString("en-US")}+ bought in past month" badge agrees with (is below) the table estimate.`);
  }
  const round = (v) => (v >= 100 ? Math.round(v / 10) * 10 : v >= 10 ? Math.round(v) : Math.round(v * 10) / 10);
  return {
    ok: true, ...base, basis,
    monthly: round(monthly), low: round(low), high: round(high), daily: Math.round((monthly / 30) * 10) / 10,
    rough: est ? est.rough : true,
    tableCategory: est ? est.tableCategory : null,
    rank: Number.isFinite(r) ? r : null,
    boughtPastMonth: badge,
    accuracy: table.accuracy,
    otherModels: table.otherModels,
    notes,
  };
}

module.exports = { estimateMonthlySales, resolveCategory, table };

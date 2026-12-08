// lib/research/sas/report.js
// A plain-words text summary of one lookup, for the PC command line. The page shows the same facts in cards.
const d = (n) => (Number.isFinite(Number(n)) && n !== null && n !== undefined ? (Number(n) < 0 ? `-$${Math.abs(Number(n)).toFixed(2)}` : `$${Number(n).toFixed(2)}`) : "n/a");
const int = (n) => (Number.isFinite(Number(n)) && n !== null && n !== undefined ? Math.round(Number(n)).toLocaleString("en-US") : "n/a");

function toText(r) {
  if (!r) return "No result.";
  if (!r.ok) return [`Could not check: ${r.error || "unknown problem"}`, r.fallback ? r.fallback : null].filter(Boolean).join("\n");
  const L = r.listing || {};
  const out = [];
  out.push(`${L.title || "(no title)"}${L.brand ? `  [${L.brand}]` : ""}`);
  out.push(`ASIN ${r.asin || L.asin || "?"}   price ${d(L.price)}   rank ${L.mainRank ? "#" + int(L.mainRank) : "n/a"}${L.mainCategory ? " in " + L.mainCategory : ""}   found by: ${r.matchedBy || "n/a"}`);
  const am = r.alerts && r.alerts.find((a) => a.code === "amazon-on-listing");
  if (am) out.push("", `*** WARNING: ${am.title}. ${am.reason}`);
  out.push("");
  const s = r.sales;
  out.push(s && s.ok ? `Sales on Amazon: about ${int(s.monthly)} a month (ESTIMATE, likely ${int(s.low)} to ${int(s.high)}${s.rough ? ", rough" : ""}). ${(s.notes && s.notes[0]) || ""}`.trim() : `Sales on Amazon: no estimate (${(s && s.reason) || "no rank"}).`);
  const k = r.sellers || {};
  out.push(`Sellers on the listing: ${k.total == null ? "n/a" : k.total} (FBA ${k.fba}, FBM ${k.fbm}, Amazon ${k.amazon}${k.unknown ? ", unknown " + k.unknown : ""})${k.estimated ? " [estimated from the page]" : ""}`);
  out.push("");
  for (const c of r.channels || []) {
    if (c.unavailable) { out.push(`${c.label}: not priced - ${c.reason || "missing data"}`); continue; }
    const win = r.winner && r.winner.id === c.id ? "  <== WINNER" : "";
    out.push(`${c.label}${win}`);
    out.push(`   sells at ${d(c.price)}; fees and costs ${d(c.perUnit.reduce((a, x) => a + x.amount, 0))}; break-even buy price ${d(c.breakEvenCost)}`);
    if (c.needsCost) out.push("   (type a buy cost with --cost to see profit)");
    else out.push(`   profit per sale ${d(c.profit)}   monthly ${d(c.monthlyProfit)} (${c.monthlyUnits == null ? "?" : c.monthlyUnits} sales)   ROI ${c.roiPercent}%   cash tied ${d(c.cashTied)}   ${c.daysToSell == null ? "" : "sells out in " + c.daysToSell + " days (" + c.turnsPerYear + " turns/yr)"}${c.sitsLong ? "   SITS >90 DAYS" : ""}`);
  }
  if (r.ebay) {
    out.push("", `eBay data: ${r.ebay.summary}`);
    if (r.ebay.priceBasis) out.push(`   price: ${r.ebay.priceBasis}`);
    if (r.ebay.unitsBasis) out.push(`   sales: ${r.ebay.unitsBasis}`);
    if (r.ebay.activeListings != null) out.push(`   ${r.ebay.activeListings} active eBay listings (Browse API)`);
    for (const n of r.ebay.notes || []) out.push(`   note: ${n}`);
  }
  if (r.winner && r.winner.message) out.push("", r.winner.message);
  if (r.alerts && r.alerts.length) { out.push("", "Alerts:"); for (const a of r.alerts) out.push(`  [${a.level.toUpperCase()}] ${a.title}: ${a.reason}`); }
  out.push("", "Estimates are labelled. Sales, your share and eBay numbers are assumptions you can change; check Seller Central's fee preview before buying stock.");
  return out.join("\n");
}

module.exports = { toText };

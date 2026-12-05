// lib/research/report.js
// Plain-words report from a research run.
const $ = (n) => (Number.isFinite(Number(n)) && n !== null ? `$${Number(n).toFixed(2)}` : "n/a");

function describe(r) {
  const lines = [];
  lines.push(`${r.position}. ${r.title.slice(0, 110)}`);
  lines.push(`   Why it sells: ${r.demand.evidence.join("; ") || "no demand evidence"}  (demand ${r.demand.score}/100)`);
  lines.push(`   Amazon: ${r.amazon.url}  |  price ${$(r.amazon.price)}  rating ${r.amazon.rating ?? "n/a"}`);
  const m = r.money;
  lines.push(`   Sell at ${$(m.sellPrice)} — ${m.sellPriceBasis}`);
  if (r.lane === "source-cheap" && m.profit) {
    const t = r.sourcing.top[0];
    lines.push(`   Source: ${$(m.cost)} — ${m.costBasis}`);
    lines.push(`   Best source: "${t.title.slice(0, 70)}" ${t.soldText || t.sold + " sold"}, ${t.rating} stars, ${$(t.price)}${t.freeShipping ? ", free shipping" : ""}  ${t.url}`);
    lines.push(`   Profit per sale: ${$(m.profit.netProfit)} (fees ${$(m.profit.totalFees)}, postage ${$(m.profit.postage)}), ROI ${m.profit.roiPercent}%, margin ${m.profit.marginPercent}%`);
    if (r.matchWarning) lines.push(`   WARNING: ${r.matchWarning}`);
  } else {
    lines.push(`   Source: ${r.sourcing.note || "none found"}`);
    const tp = r.options && r.options.targetProfit ? r.options.targetProfit : 5;
    lines.push(m.maxBuy > 0 ? `   Buy it at or under ${$(m.maxBuy)} to keep a $${tp} profit (retail, clearance, liquidation or wholesale).` : `   No buy price gives a $${tp} profit at this sell price: fees and postage take too much.`);
  }
  if (r.brandRisk) lines.push(`   Brand check: ${r.brandRisk.level}. ${r.brandRisk.reason}`);
  else if (r.brandNote) lines.push(`   Note: ${r.brandNote}`);
  if (r.ebay && r.ebay.median) lines.push(`   eBay active listings: ${r.ebay.count} found, median ${$(r.ebay.median)} (${$(r.ebay.low)} to ${$(r.ebay.high)})`);
  if (r.sellability) {
    const v = r.sellability;
    const mark = v.verdict === "red" ? "RED" : v.verdict === "yellow" ? "YELLOW" : "GREEN";
    lines.push(`   Can I sell this? ${mark} — ${v.label}`);
    for (const i of v.issues || []) {
      lines.push(`     ${i.verdict.toUpperCase()}: ${i.title}`);
      lines.push(`     ${i.reason}`);
      if (i.proofNeeded) lines.push(`     Proof needed: ${i.proofNeeded}`);
      if (i.sourceUrl) lines.push(`     Source: ${i.sourceUrl}`);
    }
  }
  return lines.join("\n");
}

function toText(run, { limit = 15 } = {}) {
  const out = [];
  out.push(`Product finder run ${run.generatedAt}`);
  out.push("Sources:");
  for (const s of run.sources) out.push(`  [${s.ok ? "ok" : "no"}] ${s.source}: ${s.detail}`);
  out.push("");
  out.push("Honest limits: Amazon rank shows what sells on Amazon, AliExpress orders show what sells at the source. eBay sold prices are not available (no free official source), so the eBay sell price is labelled as an assumption unless an eBay token is set.");
  out.push("");
  const worth = run.results.filter((r) => (r.tier || 1) < 3);
  const top = worth.slice(0, limit);
  out.push(`${worth.length} of ${run.results.length} items have a workable profit or buy price; ${run.results.length - worth.length} do not (fees and postage take the whole margin).`);
  out.push("");
  top.forEach((r) => { out.push(describe({ ...r, options: run.options })); out.push(""); });
  return out.join("\n");
}

module.exports = { toText, describe };

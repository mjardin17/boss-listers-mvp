// lib/research/draft.js
// "Make listing": turns a finder result into a DRAFT in the stock list. Unlisted, unapproved, quantity 0 (Josh does not own it yet),
// no photo (a photo of the real item comes from Josh; no marketplace photos are copied). Nothing is posted anywhere.
const { newItemRow } = require("../stockList");

const clean = (s) => String(s || "").replace(/\s+/g, " ").trim();
const titleCase = (s) => clean(s).replace(/\b([a-z])/g, (m) => m.toUpperCase());

function draftTitle(r) {
  if (r.lane === "source-cheap" && r.searchPhrase) return `${titleCase(r.searchPhrase)} - New`.slice(0, 80);
  const first = clean(String(r.title || "").split(/\s[|–—]\s|\|/)[0]);
  return first.slice(0, 80);
}

function notes(r) {
  const m = r.money || {};
  const out = ["RESEARCH DRAFT. You do not have this item yet: source it, add your own photos, set the real count, then approve."];
  if (r.demand && r.demand.evidence.length) out.push(`Why it sells: ${r.demand.evidence.join("; ")}.`);
  if (r.amazon && r.amazon.url) out.push(`Amazon page: ${r.amazon.url}`);
  if (m.sellPrice != null) out.push(`Suggested price $${Number(m.sellPrice).toFixed(2)} (${m.sellPriceBasis}).`);
  if (r.lane === "source-cheap" && r.sourcing && r.sourcing.top && r.sourcing.top[0]) {
    const t = r.sourcing.top[0];
    out.push(`Source: ${t.url} (${t.soldText || ""}, ${t.rating} stars, $${Number(t.price).toFixed(2)}${t.freeShipping ? ", free shipping" : ", shipping not included"}).`);
    if (m.profit) out.push(`Estimated profit per sale $${Number(m.profit.netProfit).toFixed(2)}, ROI ${m.profit.roiPercent}%.`);
  } else if (m.maxBuy > 0) out.push(`Buy at or under $${Number(m.maxBuy).toFixed(2)} to keep your target profit.`);
  if (r.brandNote) out.push(r.brandNote);
  if (r.brandRisk) out.push(`Brand check: ${r.brandRisk.level}. Sell genuine items only.`);
  if (r.matchWarning) out.push(`Check: ${r.matchWarning}`);
  if (r.sellability) {
    const v = r.sellability;
    out.push(`Can I sell this? ${(v.verdict || "").toUpperCase()} — ${v.label || ""}`);
    for (const i of v.issues || []) {
      out.push(`${(i.verdict || "").toUpperCase()}: ${i.title}. ${i.reason}${i.proofNeeded ? " Proof needed: " + i.proofNeeded : ""} Source: ${i.sourceUrl || ""}`.trim());
    }
  }
  return out.join("\n");
}

function buildDraftInput(r) {
  const price = r && r.money && Number(r.money.sellPrice);
  return {
    title: draftTitle(r || {}),
    price: Number.isFinite(price) && price > 0 ? Math.round(price * 100) / 100 : 0,
    quantity: 0,
    condition: "New",
    description: notes(r || {}),
  };
}

function makeDraftRow(r, { tenantId, now } = {}) {
  return newItemRow(buildDraftInput(r), { tenantId, now });
}

module.exports = { buildDraftInput, makeDraftRow, draftTitle, notes };

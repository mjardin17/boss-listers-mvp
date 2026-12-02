// lib/listofa/listingAi.js
// Connects Listofa's listing writer to BossListers' existing AI step (lib/openaiVision.js access, via aiStep.js), using Listofa's
// own prompt (listingWriter.buildListingPrompt). The AI drafts; the free writer is the safety net:
//   - AI not configured, errors, or answers badly -> the deterministic draft from your facts is returned and says why
//   - the AI answer is trimmed to eBay and Amazon limits and checked; if it still fails a check, the deterministic draft wins
// It writes a DRAFT only. Nothing is listed or posted.
const { buildListingPrompt, draftListing, checkListing, EBAY_TITLE_MAX, AMAZON_TITLE_MAX, SEARCH_TERMS_MAX_BYTES, conditionLabel } = require("./listingWriter");
const { runAiJson } = require("./aiStep");

const clip = (v, n) => String(v == null ? "" : v).replace(/\s+/g, " ").trim().slice(0, n);
const arr = (v, n, len) => (Array.isArray(v) ? v.map((x) => clip(x, len)).filter(Boolean).slice(0, n) : []);

function trimBytes(s, max) {
  let out = "";
  for (const w of clip(s, 1000).split(" ")) {
    const next = out ? `${out} ${w}` : w;
    if (Buffer.byteLength(next, "utf8") > max) break;
    out = next;
  }
  return out;
}
// Only these tags survive from an AI description; everything else (scripts, links, styles) is stripped.
function safeHtml(html) {
  return String(html || "").replace(/<\/?(?!\/?(?:h3|h4|p|ul|ol|li|b|strong|i|em|br)\b)[^>]*>/gi, "").replace(/<(\w+)\s[^>]*>/g, "<$1>").slice(0, 4000);
}

function fromAiAnswer(a, facts) {
  const o = a && typeof a === "object" ? a : {};
  const am = o.amazonListing && typeof o.amazonListing === "object" ? o.amazonListing : {};
  const spec = o.itemSpecifics && typeof o.itemSpecifics === "object" && !Array.isArray(o.itemSpecifics)
    ? Object.fromEntries(Object.entries(o.itemSpecifics).slice(0, 30).map(([k, v]) => [clip(k, 60), clip(v, 120)]).filter(([k, v]) => k && v)) : {};
  const fb = draftListing(facts);
  return { provenance: "estimated_inferred_ai",
    ebay: { title: clip(o.title, EBAY_TITLE_MAX) || fb.ebay.title, brand: clip(o.brand, 60) || fb.ebay.brand, model: clip(o.model, 80) || fb.ebay.model,
      condition: conditionLabel(o.condition || facts.condition), category: clip(o.category, 160) || fb.ebay.category, itemSpecifics: Object.keys(spec).length ? spec : fb.ebay.itemSpecifics,
      descriptionHtml: safeHtml(o.descriptionHtml) || fb.ebay.descriptionHtml },
    amazon: { title: clip(am.title, AMAZON_TITLE_MAX) || fb.amazon.title, brand: clip(am.brand, 60) || fb.amazon.brand, bulletPoints: arr(am.bulletPoints, 5, 500),
      backendSearchTerms: trimBytes(am.backendSearchTerms, SEARCH_TERMS_MAX_BYTES), prepRequired: clip(am.prepRequired, 160), ungateRecommendation: clip(am.ungateRecommendation, 240) },
    flawAndInspection: o.flawAndInspection && typeof o.flawAndInspection === "object" ? { flawsDetected: arr(o.flawAndInspection.flawsDetected, 10, 200),
      returnRiskLevel: ["Low", "Medium", "High"].includes(o.flawAndInspection.returnRiskLevel) ? o.flawAndInspection.returnRiskLevel : "Medium",
      suggestedDisclaimer: clip(o.flawAndInspection.suggestedDisclaimer, 300) } : undefined };
}

async function writeListingWithAi({ facts = {}, notes = "", itemTitle = "" } = {}, { callModel } = {}) {
  const fallback = draftListing(facts);
  const base = { fallback: { listing: fallback, check: checkListing(fallback) } };
  let ai;
  try {
    ai = await runAiJson(buildListingPrompt({ notes, itemTitle: itemTitle || facts.title }), callModel ? { callModel } : undefined);
  } catch (e) {
    return { ...base, source: "drafted_from_facts", aiUsed: false, aiError: e && e.code === "ai_off" ? "AI is not configured on this server; the free draft was used." : "The AI step failed; the free draft was used.",
      listing: fallback, check: base.fallback.check };
  }
  const listing = fromAiAnswer(ai, facts);
  const check = checkListing(listing);
  if (!check.ok) return { ...base, source: "drafted_from_facts", aiUsed: true, aiRejected: check.checks.filter((c) => c.status === "FAIL").map((c) => c.id), listing: fallback, check: base.fallback.check };
  return { ...base, source: "ai", aiUsed: true, listing, check };
}

module.exports = { writeListingWithAi, fromAiAnswer, safeHtml, trimBytes };

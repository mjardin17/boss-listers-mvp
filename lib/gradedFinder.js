// lib/gradedFinder.js
// "Worth grading?" candidate finder: for each raw card it compares the raw
// price against the chance-weighted PSA 10 / PSA 9 / PSA 8 sold value minus
// grading fee and shipping, ranks by expected profit, and emits a "Send to
// grade" shortlist that can be exported.
//
// Safety: never the Base Set 2 Charizard 4/130. Prices are suggestions only,
// never appraisals. The finder recommends a card only when confidence is
// Medium or High — never Low or None.

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { consensusForSlot } = require("./priceConsensus");
const { getPlugins } = require("./priceSources");
const { parseUSD } = require("./priceSources/pluginShape");

const SETTINGS_FILE = path.join(process.env.CARD_BRAIN_DATA_DIR || path.join(process.cwd(), "data"), "graded-finder", "settings.json");
const GRADERS = ["PSA"];
const GRADED_SLOTS = ["PSA 10", "PSA 9", "PSA 8"];
const RAW_SLOT = "raw";

const DEFAULT_CHANCE_TABLE = { "10": 25, "9": 45, "8": 25, lower: 5 };
const DEFAULT_SETTINGS = {
  gradingFee: 25,
  shippingInsurance: 0,
  chanceTable: { ...DEFAULT_CHANCE_TABLE },
  rawValueThreshold: 20, // SoldComps graded lookups only above this raw value
  rawMinForGradedLookup: 5, // raw cards below this: "graded not checked (low value)"
  soldcompsCacheDays: 30,
  ownSalesArchive: null,
  sourceWeights: { soldcomps: 3, ownSales: 3, tcgdex: 2, tcgcsv: 2, pokemonTcgIo: 1 },
};

function readSettings() {
  try {
    const raw = fs.readFileSync(SETTINGS_FILE, "utf8");
    const parsed = JSON.parse(raw);
    return { ...DEFAULT_SETTINGS, ...parsed, chanceTable: { ...DEFAULT_CHANCE_TABLE, ...(parsed.chanceTable || {}) }, sourceWeights: { ...DEFAULT_SETTINGS.sourceWeights, ...(parsed.sourceWeights || {}) } };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

function writeSettings(settings) {
  fs.mkdirSync(path.dirname(SETTINGS_FILE), { recursive: true });
  const tmp = `${SETTINGS_FILE}.${crypto.randomUUID()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(settings, null, 2), "utf8");
  fs.renameSync(tmp, SETTINGS_FILE);
  return settings;
}

function money(value) {
  if (value == null || !Number.isFinite(value)) return null;
  return Math.round(value * 100) / 100;
}

function isBase2Charizard(fields, cardId) {
  const set = String(fields?.set || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const number = String(fields?.cardNumber || "").toLowerCase().replace(/^0+/, "").replace(/\s/g, "");
  const identifier = String(cardId || "").toLowerCase();
  return (set === "base set 2" || set === "base2" || /(^|\b)base2(\b|-)/.test(identifier)) && (number === "4" || number === "4/130");
}

/** Older set / premium rarity / holo finishes are where graded premiums happen. */
function isPremiumCard(fields, meta) {
  const variant = String(fields.variant || "").toLowerCase();
  const rarity = String(fields.rarity || (meta && meta.rarity) || "").toLowerCase();
  const year = fields.year || (meta && meta.releaseDate ? String(meta.releaseDate).slice(0, 4) : null);
  const olderSet = year ? Number(year) <= 2019 : null;
  const premiumFinish = /reverse\s*holo/.test(variant) || fields.reverseHolo === true || /(^|\b)holo(?!.*reverse)/.test(variant) || fields.holo === true || fields.fullArt === true || /full.?art/.test(variant);
  const premiumRarity = /rare|ultra|secret|full.?art|rare holo|holo rare/.test(rarity);
  return Boolean(premiumFinish || premiumRarity || olderSet);
}

/** Age a source date for the consensus staleness rule. */
function sourceAgeDays(dateString, now = Date.now()) {
  if (!dateString) return null;
  const t = new Date(dateString).getTime();
  return Number.isFinite(t) ? Math.max(0, (now - t) / 86400000) : null;
}

/** Source list adapted to what consensusForSlot expects, with plugin weights. */
function adaptSources(pluginResults, settings) {
  const weights = settings.sourceWeights || {};
  return pluginResults.map((r) => ({
    name: r.name,
    label: r.label,
    value: r.value,
    date: r.date || null,
    salesCount: r.salesCount || null,
    windowDays: r.windowDays || null,
    weight: Number(weights[r.name]) || r.weight || 1,
    terms: r.terms || {},
    explanation: r.explanation || "",
    status: r.status || "unavailable",
  }));
}

function confidenceRank(confidence) {
  return { None: 0, Low: 1, Medium: 2, High: 3 }[confidence] || 0;
}

/**
 * analyzeCard({ card, settings, fetchImpl, now, creditBudget, graded })
 *
 * card: { id, cardId, fields: CardFields, conditionCheck?: {centering,corners,edges,surface} }
 * creditBudget: { remaining } — SoldComps lookups are skipped when < 21 remain.
 * graded: false to compute only the raw consensus (free sources), used for
 * batch pass 1 so no credits are spent before ranking.
 * forceGraded: owner marked "check graded" — look up graded prices even
 * when the raw value is below the SoldComps threshold or the card is not a
 * obvious premium (raw minimum still applies).
 */
async function analyzeCard({ card, settings, fetchImpl = fetch, now = Date.now(), creditBudget = {}, graded = true, forceGraded = false } = {}) {
  const fields = card.fields || {};
  const id = card.cardId || fields.cardId || `${String(fields.set || "")}-${String(fields.cardNumber || "")}`;
  const out = {
    id: card.id || id,
    cardId: id,
    fields,
    ordinal: card.ordinal,
    name: fields.name || fields.player || `Card ${id}`,
    set: fields.set || null,
    cardNumber: fields.cardNumber || null,
    variant: fields.variant || null,
    raw: { value: null, confidence: "None", sources: [], methodology: "" },
    graded: { "PSA 10": null, "PSA 9": null, "PSA 8": null },
    gradedConsensus: {},
    expectedValue: null,
    profit: null,
    multiple: null,
    eligible: false,
    eligibleReason: null,
    excluded: false,
    excludedReason: null,
    conditionCheck: card.conditionCheck || { centering: null, corners: null, edges: null, surface: null },
    conditionComplete: false,
    recommended: false,
    recommendedReason: null,
    "whereFrom": [],
  };

  // 1. Safety: never the Base Set 2 Charizard 4/130.
  if (isBase2Charizard(fields, id)) {
    out.excluded = true;
    out.excludedReason = "Excluded by the Base Set 2 Charizard 4/130 sale restriction.";
    return out;
  }

  // 2. Raw price consensus across all raw sources.
  const rawPlugins = getPlugins({ kind: "raw", enabledOnly: true });
  const rawResults = await Promise.all(rawPlugins.map(async (p) => {
    let r;
    try { r = await p.fetch({ fields, slot: RAW_SLOT, fetchImpl, settings }); }
    catch (e) { r = { name: p.name, label: p.label, status: "unavailable", explanation: `Plugin error: ${String(e.message).slice(0, 160)}` }; }
    return { ...r, weight: p.weight };
  }));
  const rawSources = adaptSources(rawResults, settings);
  out.raw = consensusForSlot({ sources: rawSources, slot: "raw", now });
  out.raw.value = money(out.raw.value);
  out.raw.sources.forEach((s) => out["whereFrom"].push({ slot: "raw", ...s }));

  const rawValue = out.raw.value;

  // 3. Eligibility for graded lookup: raw price band + premium set/rarity.
  //    "check graded" (forceGraded) overrides the premium/threshold filters;
  //    only the raw baseline and the $5 minimum are hard requirements.
  if (rawValue == null) {
    out.eligible = false;
    out.eligibleReason = "No raw price source available — cannot establish the raw baseline.";
    return out;
  }
  if (rawValue < settings.rawMinForGradedLookup) {
    out.eligible = false;
    out.eligibleReason = `Raw value ${money(rawValue)} is below the $${settings.rawMinForGradedLookup} minimum — graded not checked (low value).`;
    return out;
  }
  const premium = isPremiumCard(fields);
  const aboveThreshold = rawValue >= settings.rawValueThreshold;
  out.eligible = premium && aboveThreshold;
  let eligibilityBits = [];
  if (!premium) eligibilityBits.push("not a premium set/rarity (holo / reverse holo / full art / rare / older set)");
  if (!aboveThreshold) eligibilityBits.push(`raw value ${money(rawValue)} is below the $${settings.rawValueThreshold} SoldComps threshold`);
  if (!out.eligible && !forceGraded) {
    out.eligibleReason = `Raw value ${money(rawValue)} — ${eligibilityBits.join("; ")} — graded lookup skipped unless you mark "check graded".`;
    return out;
  }
  if (!out.eligible && forceGraded) {
    out.eligibleReason = `Owner-marked "check graded" (${eligibilityBits.join("; ")}).`;
  }

  // 4. Graded sold-median consensus (PSA 10 / 9 / 8). SoldComps is the only
  //    live completed-sale source; it costs ~21 credits, so it is skipped
  //    when the monthly credit budget is nearly gone. Skipped entirely when
  //    graded === false (batch pass 1: raw only, no credits spent).
  if (graded && (out.eligible || forceGraded)) {
    const canSoldComps = creditBudget.remaining == null || creditBudget.remaining >= 21;
    const gradedPlugins = getPlugins({ kind: "graded", enabledOnly: true });
    const gradedResults = await Promise.all(GRADED_SLOTS.map(async (slot) => {
    const perSlot = [];
    for (const plugin of gradedPlugins) {
      if (plugin.name === "soldcomps" && !canSoldComps) {
        perSlot.push({ name: plugin.name, label: plugin.label, status: "unavailable", value: null, weight: plugin.weight, explanation: "SoldComps credit budget nearly exhausted — lookup skipped this cycle." });
        continue;
      }
      let r;
      try { r = await plugin.fetch({ fields, slot, fetchImpl, settings }); }
      catch (e) { r = { name: plugin.name, label: plugin.label, status: "unavailable", explanation: `Plugin error: ${String(e.message).slice(0, 160)}` }; }
      perSlot.push({ ...r, weight: plugin.weight });
      if (plugin.name === "soldcomps" && r.status === "price_available" && r.creditsCharged != null) {
          creditBudget.remaining = Math.max(0, creditBudget.remaining - r.creditsCharged);
          creditBudget.used = (creditBudget.used || 0) + r.creditsCharged;
        }
      }
      return { slot, sources: adaptSources(perSlot, settings) };
    }));

    for (const { slot, sources } of gradedResults) {
      const consensus = consensusForSlot({ sources, slot, now });
      out.gradedConsensus[slot] = consensus;
      out.graded[slot] = consensus.value;
      out["whereFrom"].push({ slot, sources: consensus.sources, dropped: consensus.dropped, confidence: consensus.confidence });
    }
  }

  // 5. Expected value = chance-weighted grade prices − fee − shipping.
  const table = settings.chanceTable || DEFAULT_CHANCE_TABLE;
  const totalWeight = Object.values(table).reduce((sum, w) => sum + Number(w || 0), 0);
  const gradeKey = { "PSA 10": "10", "PSA 9": "9", "PSA 8": "8" };
  let weightedSum = 0;
  let usedWeight = 0;
  const usedGrades = [];
  for (const slot of GRADED_SLOTS) {
    const grade = gradeKey[slot];
    const weight = Number(table[grade] || 0);
    if (weight <= 0) continue;
    const price = out.graded[slot];
    if (price == null) continue; // no sold evidence for this grade — its weight is dropped, not guessed
    weightedSum += price * weight;
    usedWeight += weight;
    usedGrades.push(slot);
  }
  const fee = Number(settings.gradingFee || 0);
  const shipping = Number(settings.shippingInsurance || 0);
  if (usedWeight > 0) {
    const expectedGross = weightedSum / usedWeight; // weights renormalised over available grades only
    out.expectedValue = money(expectedGross - fee - shipping);
    out.profit = money(out.expectedValue - rawValue);
  } else {
    out.expectedValue = null;
    out.profit = null;
  }
  const p10 = out.graded["PSA 10"];
  if (p10 && rawValue > 0) out.multiple = Math.round((p10 / rawValue) * 100) / 100;

  // 6. Confidence gating: recommend only when raw confidence and the graded
  //    slots used in EV are Medium or High.
  const rawOk = out.raw.confidence === "Medium" || out.raw.confidence === "High";
  const bestGraded = usedGrades.length ? Math.max(...usedGrades.map((g) => confidenceRank(out.gradedConsensus[g].confidence))) : 0;
  const gradedOk = bestGraded >= 2;
  out.conditionComplete = [out.conditionCheck.centering, out.conditionCheck.corners, out.conditionCheck.edges, out.conditionCheck.surface].every((v) => v === true);
  if (!rawOk) out.recommendedReason = `Raw price confidence is ${out.raw.confidence} — need Medium or High.`;
  else if (!gradedOk) out.recommendedReason = "No graded slot has Medium-or-High confidence — not enough sales evidence.";
  else {
    out.recommended = true;
    out.recommendedReason = out.conditionComplete ? null : "Recommended — complete the condition check before sending.";
  }

  return out;
}

/**
 * runBatch({ cards, settings, fetchImpl, now, creditBudget })
 *
 * Rank every candidate by raw value (raw sources are free), spend the
 * SoldComps monthly budget on the top ones first, and list the rest as
 * "not priced yet" in raw-value order. Nothing is skipped silently — counts
 * are reported for every bucket.
 */
async function runBatch({ cards = [], settings, fetchImpl = fetch, now = Date.now(), creditBudget = { remaining: 0, used: 0 } } = {}) {
  // Pass 1: raw consensus for every candidate — no credits spent.
  const allCandidates = [];
  for (const card of cards) {
    if (isBase2Charizard(card.fields || {}, card.cardId || (card.fields || {}).cardId)) continue;
    const analyzed = await analyzeCard({ card, settings, fetchImpl, now, creditBudget, graded: false });
    analyzed.forceGraded = Boolean(card.forceGraded);
    allCandidates.push(analyzed);
  }

  // Rank by raw value descending so money cards get graded lookups first.
  allCandidates.sort((a, b) => (b.raw.value || 0) - (a.raw.value || 0) || a.name.localeCompare(b.name));

  const threshold = settings.rawValueThreshold;
  const minForGraded = settings.rawMinForGradedLookup;
  const eligibleForGraded = allCandidates.filter((c) => (c.eligible || c.forceGraded) && c.raw.value != null && c.raw.value >= minForGraded);

  // Pass 2: graded lookups for as many as the budget allows (~42 credits per
  // card for PSA 10 and PSA 9; PSA 8 is added only if credits remain).
  const budget = { remaining: creditBudget.remaining != null ? creditBudget.remaining : 0, used: creditBudget.used || 0 };
  const gradedDone = [];
  for (const candidate of eligibleForGraded) {
    if (budget.remaining >= 42) {
      const reAnalyzed = await analyzeCard({ card: candidate, settings, fetchImpl, now, creditBudget: budget, graded: true, forceGraded: candidate.forceGraded });
      gradedDone.push(reAnalyzed);
    } else {
      break;
    }
  }

  const gradedIds = new Set(gradedDone.map((c) => c.id));
  const notPricedYet = allCandidates.filter((c) => !gradedIds.has(c.id)); // raw-value order, nothing skipped silently

  // Rank graded cards by expected profit descending.
  gradedDone.sort((a, b) => {
    const pa = a.profit == null ? -Infinity : a.profit;
    const pb = b.profit == null ? -Infinity : b.profit;
    return pb - pa || (b.raw.value || 0) - (a.raw.value || 0);
  });

  const shortlist = gradedDone.filter((c) => c.recommended && c.conditionComplete);
  return {
    settings,
    totalCandidates: allCandidates.length,
    rawPriced: allCandidates.length,
    gradedLookups: gradedDone.length,
    notPricedYet: notPricedYet.length,
    creditBudget: { remaining: budget.remaining, used: budget.used, lookupsFunded: gradedDone.length },
    candidates: gradedDone,
    notPricedYet,
    shortlist,
  };
}

/** CSV export of the "Send to grade" shortlist. */
function exportShortlistCsv(run) {
  const header = ["name", "set", "cardNumber", "variant", "raw", "PSA 10", "PSA 9", "PSA 8", "expectedValue", "profit", "multiple", "conditionComplete", "recommendedReason"];
  const esc = (v) => String(v == null ? "" : v).replace(/"/g, '""');
  const lines = [header.join(",")];
  for (const c of run.shortlist) {
    lines.push([
      esc(c.name), esc(c.set), esc(c.cardNumber), esc(c.variant),
      c.raw.value, c.graded["PSA 10"], c.graded["PSA 9"], c.graded["PSA 8"],
      c.expectedValue, c.profit, c.multiple, c.conditionComplete, esc(c.recommendedReason || ""),
    ].join(","));
  }
  return lines.join("\n");
}

module.exports = {
  analyzeCard,
  runBatch,
  exportShortlistCsv,
  readSettings,
  writeSettings,
  DEFAULT_SETTINGS,
  GRADED_SLOTS,
  RAW_SLOT,
  isBase2Charizard,
  isPremiumCard,
};

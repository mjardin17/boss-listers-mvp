"use strict";

// Part B: Buy Offer pure math, protections, seller offer sheet, cost allocation, and plan-vs-actual.
// All money is integer cents. Real data only — never invents prices or fills in owner rules.

const { normalizeName, normalizeNumber } = require("../cardValue/match");
const { floorCents, ceilCents, percentCeilCents } = require("./money");
const { auditSlab } = require("./slab");

const CONDITIONS = Object.freeze([
  "near_mint",
  "lightly_played",
  "moderately_played",
  "heavily_played",
  "damaged",
  "not_checked",
]);

const CONDITION_LABELS = Object.freeze({
  near_mint: "Near Mint",
  lightly_played: "Lightly Played",
  moderately_played: "Moderately Played",
  heavily_played: "Heavily Played",
  damaged: "Damaged",
  not_checked: "Not Checked",
});

// Rules start BLANK until the owner types them. Never fill in assumed numbers.
const EMPTY_RULES = Object.freeze({
  sellingFeePct: null,
  shippingAndSuppliesCents: null,
  unsoldSharePct: null,
  targetProfitPct: null,
  minProfitPerCardCents: null,
  bulkPriceCents: null,
  bulkThresholdCents: null,
  maxPerCardCents: null,
  maxPerCollectionCents: null,
  staleOrThinCutPct: null,
  startingOfferDiscountPct: null,
  inHandConfirmOverCents: null,
  maxSourceGapPct: null,
  conditionPercents: Object.freeze({
    near_mint: null,
    lightly_played: null,
    moderately_played: null,
    heavily_played: null,
    damaged: null,
  }),
});

function numOrNull(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function normalizeCondition(raw) {
  const s = normalizeName(raw || "");
  if (!s) return "not_checked";
  if (s === "nm" || s === "near mint" || s === "mint" || s === "m" || s === "near_mint") return "near_mint";
  if (s === "lp" || s === "light" || s === "lightly played" || s === "light play" || s === "excellent" || s === "ex") return "lightly_played";
  if (s === "mp" || s === "moderate" || s === "moderately played" || s === "moderate play" || s === "good" || s === "gd") return "moderately_played";
  if (s === "hp" || s === "heavy" || s === "heavily played" || s === "heavy play" || s === "played" || s === "pl") return "heavily_played";
  if (s === "dmg" || s === "d" || s === "damaged" || s === "poor" || s === "pr") return "damaged";
  if (s === "not checked" || s === "unchecked" || s === "unknown" || s === "not_checked") return "not_checked";
  return "not_checked";
}

/**
 * Checks whether the owner has entered their required buying rules.
 * Never silently supplies made-up defaults.
 */
function validateRules(rules = {}) {
  const r = rules || {};
  const missing = [];
  if (numOrNull(r.sellingFeePct) === null) missing.push("Selling fee %");
  if (numOrNull(r.shippingAndSuppliesCents) === null) missing.push("Shipping & supplies per order");
  if (numOrNull(r.unsoldSharePct) === null) missing.push("Share that will not sell %");
  if (numOrNull(r.targetProfitPct) === null) missing.push("Profit wanted %");
  if (numOrNull(r.minProfitPerCardCents) === null) missing.push("Smallest profit per card");
  if (numOrNull(r.bulkPriceCents) === null) missing.push("Price per bulk card");
  if (numOrNull(r.startingOfferDiscountPct) === null) missing.push("Starting offer % below walk-away");
  if (numOrNull(r.inHandConfirmOverCents) === null) missing.push("In-hand confirm threshold ($)");
  return {
    complete: missing.length === 0,
    missing,
  };
}

/**
 * Flags duplicate cards in a collection (same card photographed twice, or duplicate slab cert).
 */
function detectDuplicateItems(items = []) {
  const bySignature = new Map();
  const byCert = new Map();
  const duplicateIds = new Set();
  const duplicateGroups = [];

  for (const item of items) {
    if (!item || !item.id) continue;

    // 1. Exact slab cert duplicate
    if (item.slab?.certNumber) {
      const certKey = `${String(item.slab.company || "").toUpperCase()}:${String(item.slab.certNumber).replace(/[\s#-]+/g, "").toLowerCase()}`;
      if (!byCert.has(certKey)) byCert.set(certKey, []);
      byCert.get(certKey).push(item.id);
    }

    // 2. Same card photographed/added separately (distinct entries for same card identity)
    const nameKey = normalizeName(item.name || item.player || "");
    const setKey = normalizeName(item.set || "");
    const numKey = normalizeNumber(item.number || item.cardNumber || "");
    const verKey = normalizeName(item.version || item.variant || "");
    const firstEd = item.firstEdition ? "1st" : "unl";
    const sig = item.catalogId
      ? `cat:${item.catalogId}:${verKey}:${firstEd}`
      : (nameKey && (numKey || setKey) ? `txt:${nameKey}:${setKey}:${numKey}:${verKey}:${firstEd}` : null);

    if (sig) {
      if (!bySignature.has(sig)) bySignature.set(sig, []);
      bySignature.get(sig).push(item.id);
    }
  }

  for (const [sig, ids] of bySignature.entries()) {
    if (ids.length > 1) {
      ids.forEach((id) => duplicateIds.add(id));
      duplicateGroups.push({ type: "same_card_scanned_twice", key: sig, itemIds: ids });
    }
  }

  for (const [certKey, ids] of byCert.entries()) {
    if (ids.length > 1) {
      ids.forEach((id) => duplicateIds.add(id));
      duplicateGroups.push({ type: "duplicate_cert", key: certKey, itemIds: ids });
    }
  }

  return { duplicateIds, duplicateGroups };
}

/**
 * Computes the conservative per-card and line-total buy offer in integer cents.
 *
 * Hard rules enforced:
 * - Unsure card (not confirmed, or missing set/version/1st-ed confirmation) -> $0.
 * - Condition "not_checked" -> NEVER valued as Near Mint ($0 until checked).
 * - Unverified slab -> NEVER counted at graded value ($0 + blocking flag).
 * - Missing or zero trusted price -> $0 (listed in missing prices).
 * - Market price * condition % (or connected source condition price) - stale/thin cut
 *   - selling fee - shipping/supplies - share not sold - profit wanted.
 * - Cards too cheap to sell alone go to bulk (at owner's bulkPriceCents).
 * - Never below zero. Round down.
 */
function calculateCardOffer(item, rules = {}, { existingCerts = [] } = {}) {
  const r = rules || {};
  const qty = Number.isInteger(Number(item.quantity)) && Number(item.quantity) > 0 ? Number(item.quantity) : 1;
  const condition = CONDITIONS.includes(item.condition) ? item.condition : normalizeCondition(item.condition);
  const sellingFeePct = Math.max(0, numOrNull(r.sellingFeePct) ?? 0);
  const shippingCents = Math.max(0, Math.round(numOrNull(r.shippingAndSuppliesCents) ?? 0));
  const unsoldSharePct = Math.max(0, numOrNull(r.unsoldSharePct) ?? 0);
  const targetProfitPct = Math.max(0, numOrNull(r.targetProfitPct) ?? 0);
  const minProfitCents = Math.max(0, Math.round(numOrNull(r.minProfitPerCardCents) ?? 0));
  const bulkPriceCents = Math.max(0, Math.round(numOrNull(r.bulkPriceCents) ?? 0));
  const bulkThresholdCents = Math.max(0, Math.round(numOrNull(r.bulkThresholdCents) ?? 0));
  const maxPerCardCents = numOrNull(r.maxPerCardCents);
  const staleOrThinCutPct = Math.max(0, numOrNull(r.staleOrThinCutPct) ?? 0);
  const condPercents = r.conditionPercents || {};

  const zeroResult = (reason, extra = {}) => ({
    id: item.id,
    quantity: qty,
    condition,
    conditionLabel: CONDITION_LABELS[condition],
    counted: false,
    reason,
    baseMarketCents: item.trustedPriceCents ?? null,
    expectedSalePerCardCents: 0,
    expectedNetSalePerCardCents: 0,
    offerPerCardCents: 0,
    expectedSaleTotalCents: 0,
    expectedNetSaleTotalCents: 0,
    offerTotalCents: 0,
    isBulk: false,
    cappedByMaxCard: false,
    breakdown: null,
    ...extra,
  });

  // 1. Must be a sure match including set, version, and 1st edition check
  const hasIdentity = Boolean(item.name && item.set && item.number);
  const sureMatch = Boolean(item.confirmed === true && hasIdentity && (item.version || item.graded));
  if (!sureMatch) {
    return zeroResult("Unsure match — confirm card, set, version, and 1st edition first ($0 until confirmed).", {
      unsure: true,
    });
  }

  // 2. Slab audit: unverified slab cannot be counted at graded value
  if (item.graded && item.slab) {
    const slabAudit = auditSlab({ slab: item.slab, cardSeen: item.cardSeen || null, existingCerts });
    if (slabAudit.blocksGradedOffer) {
      return zeroResult("Unverified or flagged slab — verify cert number before counting at graded value ($0).", {
        slabBlocked: true,
        slabFlags: slabAudit.flags,
      });
    }
  }

  // 3. Condition "not_checked" is NEVER valued as Near Mint (only raw cards need raw condition check)
  if (!item.graded && condition === "not_checked") {
    return zeroResult("Condition is Not Checked — never valued as Near Mint ($0 until checked).", {
      notChecked: true,
    });
  }

  // 4. Blocking price source gap or asking-only source
  if (item.priceCheck?.blocksOffer) {
    return zeroResult(item.priceCheck.blockReason || "Price sources differ too much — check before offering ($0).", {
      sourceBlocked: true,
    });
  }

  // 5. Determine trusted base USD price (from Part C lowest trusted source or explicit trustedPriceCents)
  const rawBaseCents = item.priceCheck?.trustedOfferCents != null
    ? Math.round(Number(item.priceCheck.trustedOfferCents))
    : (item.trustedPriceCents != null && Number.isFinite(Number(item.trustedPriceCents)) && Number(item.trustedPriceCents) > 0
        ? Math.round(Number(item.trustedPriceCents))
        : null);

  if (rawBaseCents == null || rawBaseCents <= 0) {
    return zeroResult("Price not available — missing prices are never filled in ($0).", {
      missingPrice: true,
    });
  }

  // 6. Condition pricing: use connected source's condition price ONLY if explicitly provided;
  // otherwise use owner's condition percent (never assumed if owner left it blank!).
  let conditionAdjustedCents = rawBaseCents;
  let conditionPriceSource = "Graded exact quote";
  let conditionPctUsed = 100;

  if (!item.graded) {
    const sourceCondCents = item.sourceConditionPrices?.[condition] != null
      ? Math.round(Number(item.sourceConditionPrices[condition]))
      : null;

    if (sourceCondCents != null && sourceCondCents > 0) {
      conditionAdjustedCents = sourceCondCents;
      conditionPriceSource = `Source ${CONDITION_LABELS[condition]} price`;
    } else {
      const ownerPct = numOrNull(condPercents[condition]);
      if (ownerPct === null || ownerPct < 0 || ownerPct > 100) {
        return zeroResult(`Set your ${CONDITION_LABELS[condition]} % in Buying Rules first ($0 until set).`, {
          missingConditionRule: condition,
        });
      }
      conditionPctUsed = ownerPct;
      conditionAdjustedCents = floorCents((rawBaseCents * ownerPct) / 100);
      conditionPriceSource = `Your ${CONDITION_LABELS[condition]} % (${ownerPct}%)`;
    }
  }

  // 7. Extra cut for stale or thin prices
  const isStaleOrThin = Boolean(item.stalePrice || item.thinMarket || item.priceCheck?.stale);
  const staleCutCents = isStaleOrThin && staleOrThinCutPct > 0
    ? percentCeilCents(conditionAdjustedCents, staleOrThinCutPct)
    : 0;
  const effectiveSaleCents = Math.max(0, conditionAdjustedCents - staleCutCents);

  // 8. Deduct selling fee, shipping/supplies, share that will not sell, and wanted profit
  const sellingFeeCents = percentCeilCents(effectiveSaleCents, sellingFeePct);
  const unsoldReserveCents = percentCeilCents(effectiveSaleCents, unsoldSharePct);
  const netProceedsBeforeProfitCents = Math.max(0, effectiveSaleCents - sellingFeeCents - shippingCents - unsoldReserveCents);
  const pctProfitWantedCents = percentCeilCents(effectiveSaleCents, targetProfitPct);
  const profitWantedCents = Math.max(pctProfitWantedCents, minProfitCents);
  const rawSingleOfferCents = floorCents(effectiveSaleCents - sellingFeeCents - shippingCents - unsoldReserveCents - profitWantedCents);

  // 9. Bulk check: cards too cheap to sell alone go to bulk
  const tooCheapToSellAlone =
    (bulkThresholdCents > 0 && effectiveSaleCents < bulkThresholdCents) ||
    netProceedsBeforeProfitCents <= minProfitCents ||
    rawSingleOfferCents <= bulkPriceCents;

  let offerPerCardCents;
  let isBulk = false;
  if (tooCheapToSellAlone) {
    isBulk = true;
    offerPerCardCents = Math.max(0, floorCents(bulkPriceCents));
  } else {
    offerPerCardCents = Math.max(0, floorCents(rawSingleOfferCents));
  }

  // 10. Cap per card if owner set maxPerCardCents
  let cappedByMaxCard = false;
  if (maxPerCardCents !== null && maxPerCardCents >= 0 && offerPerCardCents > Math.floor(maxPerCardCents)) {
    offerPerCardCents = Math.floor(maxPerCardCents);
    cappedByMaxCard = true;
  }

  const expectedSalePerCardCents = isBulk ? Math.max(effectiveSaleCents, bulkPriceCents) : effectiveSaleCents;
  const expectedNetSalePerCardCents = isBulk ? bulkPriceCents : netProceedsBeforeProfitCents;

  return {
    id: item.id,
    quantity: qty,
    condition,
    conditionLabel: CONDITION_LABELS[condition],
    counted: true,
    reason: isBulk
      ? `Too cheap to sell alone — counted as bulk at $${(bulkPriceCents / 100).toFixed(2)}/card.`
      : cappedByMaxCard
        ? `Capped at your max per card ($${(offerPerCardCents / 100).toFixed(2)}).`
        : "Valued using your buying rules.",
    baseMarketCents: rawBaseCents,
    conditionPriceSource,
    conditionPctUsed,
    expectedSalePerCardCents,
    expectedNetSalePerCardCents,
    offerPerCardCents,
    expectedSaleTotalCents: expectedSalePerCardCents * qty,
    expectedNetSaleTotalCents: expectedNetSalePerCardCents * qty,
    offerTotalCents: offerPerCardCents * qty,
    isBulk,
    cappedByMaxCard,
    isStaleOrThin,
    breakdown: {
      baseMarketCents: rawBaseCents,
      conditionAdjustedCents,
      staleCutCents,
      effectiveSaleCents,
      sellingFeeCents,
      shippingCents,
      unsoldReserveCents,
      profitWantedCents,
      netProceedsBeforeProfitCents,
      rawSingleOfferCents,
      finalOfferPerCardCents: offerPerCardCents,
    },
  };
}

/**
 * Full Buy Offer evaluation for a collection:
 * - Four headline numbers: expected sale, max walk-away pay, starting offer, profit at seller asking
 * - Seller asking verdict: GOOD, CLOSE, or WALK AWAY with reason
 * - Protections & warnings (concentration, stale/missing, price jump, unsure, counterfeit/slab check, too many unchecked, duplicates)
 * - Readiness gate: offerReady is false until rules are filled AND every card over inHandConfirmOverCents is confirmed in hand.
 */
function evaluateBuyOffer({
  items = [],
  rules = {},
  sellerAskingCents = null,
  nowMs = Date.now(),
} = {}) {
  const list = Array.isArray(items) ? items : [];
  const rulesStatus = validateRules(rules);
  const { duplicateIds, duplicateGroups } = detectDuplicateItems(list);

  // Collect all slab certs for duplicate checking
  const allCerts = list
    .filter((i) => i?.graded && i?.slab?.certNumber)
    .map((i) => ({ id: i.id, company: i.slab.company, certNumber: i.slab.certNumber }));

  const cardResults = list.map((item) => {
    const otherCerts = allCerts.filter((c) => c.id !== item.id);
    const calc = calculateCardOffer(item, rules, { existingCerts: otherCerts });
    return {
      item,
      ...calc,
      isDuplicate: duplicateIds.has(item.id),
    };
  });

  const expectedGrossSaleCents = cardResults.reduce((s, r) => s + r.expectedSaleTotalCents, 0);
  const expectedNetProceedsCents = cardResults.reduce((s, r) => s + r.expectedNetSaleTotalCents, 0);
  const uncappedMaxPayCents = cardResults.reduce((s, r) => s + r.offerTotalCents, 0);

  const maxPerCollectionCents = numOrNull(rules?.maxPerCollectionCents);
  let maxPayCents = uncappedMaxPayCents;
  let cappedByMaxCollection = false;
  if (maxPerCollectionCents !== null && maxPerCollectionCents >= 0 && maxPayCents > Math.floor(maxPerCollectionCents)) {
    maxPayCents = Math.floor(maxPerCollectionCents);
    cappedByMaxCollection = true;
  }
  maxPayCents = Math.max(0, floorCents(maxPayCents));

  const startDiscountPct = Math.max(0, Math.min(90, numOrNull(rules?.startingOfferDiscountPct) ?? 0));
  const startingOfferCents = Math.min(
    maxPayCents,
    Math.max(0, floorCents((maxPayCents * (100 - startDiscountPct)) / 100))
  );

  // Seller asking evaluation
  const ask = sellerAskingCents != null && Number.isFinite(Number(sellerAskingCents)) && Number(sellerAskingCents) >= 0
    ? Math.round(Number(sellerAskingCents))
    : null;
  const profitAtAskingCents = ask !== null ? expectedNetProceedsCents - ask : null;

  let askingVerdict = null;
  let askingReason = null;
  if (ask !== null) {
    if (ask <= maxPayCents && maxPayCents > 0) {
      askingVerdict = "GOOD";
      askingReason = ask <= startingOfferCents
        ? `Seller's ask ($${(ask / 100).toFixed(2)}) is at or below your starting offer ($${(startingOfferCents / 100).toFixed(2)}) and clears your full profit target.`
        : `Seller's ask ($${(ask / 100).toFixed(2)}) is at or below your walk-away max ($${(maxPayCents / 100).toFixed(2)}) and meets your profit rules.`;
    } else if (ask <= Math.round(maxPayCents * 1.12) && profitAtAskingCents > 0) {
      askingVerdict = "CLOSE";
      askingReason = `Seller's ask ($${(ask / 100).toFixed(2)}) is $${((ask - maxPayCents) / 100).toFixed(2)} above your walk-away max ($${(maxPayCents / 100).toFixed(2)}). Counter at $${(startingOfferCents / 100).toFixed(2)} and do not pass $${(maxPayCents / 100).toFixed(2)}.`;
    } else {
      askingVerdict = "WALK AWAY";
      askingReason = profitAtAskingCents <= 0
        ? `Paying $${(ask / 100).toFixed(2)} leaves $${(profitAtAskingCents / 100).toFixed(2)} after fees, shipping, and unsold stock — you lose money.`
        : `Seller's ask ($${(ask / 100).toFixed(2)}) is too far above your walk-away max ($${(maxPayCents / 100).toFixed(2)}).`;
    }
  }

  // Protections & warnings
  const warnings = [];
  const blockers = [];

  if (!rulesStatus.complete) {
    blockers.push({
      code: "rules_incomplete",
      text: `Fill in your buying rules first: ${rulesStatus.missing.join(", ")}.`,
    });
  }

  const totalUnits = cardResults.reduce((s, r) => s + r.quantity, 0);
  const unsureCards = cardResults.filter((r) => r.unsure);
  const notCheckedCards = cardResults.filter((r) => r.notChecked);
  const missingPriceCards = cardResults.filter((r) => r.missingPrice).map((r) => ({
    id: r.id,
    name: r.item.name || "Unknown card",
    set: r.item.set || "Unknown set",
    number: r.item.number || "—",
    reason: r.reason,
  }));
  const staleCards = cardResults.filter((r) => r.isStaleOrThin);
  const jumpedCards = cardResults.filter((r) => Number(r.item.priceJumpedPct || 0) >= 30 || r.item.priceJumped === true);
  const sourceBlockedCards = cardResults.filter((r) => r.sourceBlocked);
  const slabBlockedCards = cardResults.filter((r) => r.slabBlocked);

  if (unsureCards.length > 0) {
    warnings.push({
      code: "unsure_cards",
      severity: "high",
      text: `${unsureCards.length} card(s) have an unsure set, version, or 1st edition and currently count as $0.`,
    });
  }

  if (missingPriceCards.length > 0) {
    warnings.push({
      code: "missing_prices",
      severity: "medium",
      text: `${missingPriceCards.length} card(s) have no available price and count as $0 (never filled in).`,
    });
  }

  if (staleCards.length > 0) {
    warnings.push({
      code: "stale_or_thin_prices",
      severity: "medium",
      text: `${staleCards.length} card(s) have an old or thin price.${rules?.staleOrThinCutPct ? ` Extra ${rules.staleOrThinCutPct}% cut applied.` : " Consider setting an extra cut for old/thin prices."}`,
    });
  }

  if (jumpedCards.length > 0) {
    warnings.push({
      code: "price_jumped",
      severity: "high",
      text: `${jumpedCards.length} card(s) recently jumped in price — verify demand before paying near peak.`,
    });
  }

  if (duplicateGroups.length > 0) {
    warnings.push({
      code: "duplicate_cards",
      severity: "high",
      text: `${duplicateGroups.length} duplicate card/cert group(s) detected (same card scanned twice or cloned cert). Check before offering.`,
    });
  }

  const notCheckedUnits = notCheckedCards.reduce((s, r) => s + r.quantity, 0);
  if (notCheckedCards.length > 0) {
    const share = totalUnits > 0 ? Math.round((notCheckedUnits / totalUnits) * 100) : 0;
    warnings.push({
      code: "not_checked_cards",
      severity: share >= 20 ? "high" : "medium",
      text: `${notCheckedUnits} of ${totalUnits} card(s) (${share}%) are Not Checked and count as $0 (never valued as Near Mint).`,
    });
  }

  // Concentration risk: one card is >= 35% of total expected value when collection has >= 3 valued cards
  const valuedCards = cardResults.filter((r) => r.counted && r.expectedSaleTotalCents > 0);
  if (valuedCards.length >= 3 && expectedGrossSaleCents > 0) {
    const biggest = [...valuedCards].sort((a, b) => b.expectedSaleTotalCents - a.expectedSaleTotalCents)[0];
    const pct = Math.round((biggest.expectedSaleTotalCents / expectedGrossSaleCents) * 100);
    if (pct >= 35) {
      warnings.push({
        code: "concentration_risk",
        severity: "high",
        text: `One card (${biggest.item.name} #${biggest.item.number}) makes up ${pct}% of the entire collection's value. Inspect it extra carefully.`,
      });
    }
  }

  // High-value in-hand authentication / counterfeit / swapped-slab check & READY GATE
  const confirmThreshold = numOrNull(rules?.inHandConfirmOverCents);
  const highValueNeedsInHand = [];
  if (confirmThreshold !== null && confirmThreshold >= 0) {
    for (const r of cardResults) {
      const valueToCheck = Math.max(r.expectedSalePerCardCents, r.baseMarketCents || 0);
      if (valueToCheck >= confirmThreshold && r.item.confirmedInHand !== true) {
        highValueNeedsInHand.push({
          id: r.id,
          name: r.item.name || "Unknown card",
          number: r.item.number || "—",
          valueCents: valueToCheck,
          graded: Boolean(r.item.graded),
        });
      }
    }
  }

  if (highValueNeedsInHand.length > 0) {
    const msg = `${highValueNeedsInHand.length} high-value card(s) at or above $${(confirmThreshold / 100).toFixed(2)} must be checked in hand for fakes, alterations, or a swapped slab before the offer is ready.`;
    warnings.push({ code: "high_value_in_hand_check", severity: "high", text: msg });
    blockers.push({ code: "in_hand_confirm_required", text: msg, cardIds: highValueNeedsInHand.map((c) => c.id) });
  }

  if (sourceBlockedCards.length > 0) {
    blockers.push({
      code: "source_gap_blocked",
      text: `${sourceBlockedCards.length} card(s) have price sources too far apart (or asking-only). Review those prices before offering.`,
      cardIds: sourceBlockedCards.map((c) => c.id),
    });
  }

  if (slabBlockedCards.length > 0) {
    blockers.push({
      code: "unverified_slab",
      text: `${slabBlockedCards.length} graded slab(s) are not verified or have cert/label warnings. Verify before counting at graded value.`,
      cardIds: slabBlockedCards.map((c) => c.id),
    });
  }

  if (cappedByMaxCollection) {
    warnings.push({
      code: "max_collection_cap",
      severity: "medium",
      text: `Walk-away max was capped at your collection limit of $${(maxPayCents / 100).toFixed(2)} (uncapped math was $${(uncappedMaxPayCents / 100).toFixed(2)}).`,
    });
  }

  const offerReady = blockers.length === 0 && list.length > 0 && maxPayCents >= 0;

  return {
    evaluatedAt: new Date(nowMs).toISOString(),
    rulesComplete: rulesStatus.complete,
    missingRules: rulesStatus.missing,
    totalCards: totalUnits,
    uniqueRows: list.length,
    countedRows: cardResults.filter((r) => r.counted).length,
    bulkCount: cardResults.filter((r) => r.isBulk).reduce((s, r) => s + r.quantity, 0),
    // Four headline numbers
    expectedGrossSaleCents,
    expectedNetProceedsCents,
    uncappedMaxPayCents,
    maxPayCents,
    startingOfferCents,
    sellerAskingCents: ask,
    profitAtAskingCents,
    askingVerdict,
    askingReason,
    cappedByMaxCollection,
    // Protections & gate
    offerReady,
    blockers,
    warnings,
    missingPriceCards,
    highValueNeedsInHand,
    duplicateGroups,
    cards: cardResults,
  };
}

/**
 * Clean Offer Sheet for the seller.
 * HARD RULE: NEVER includes profit, fees, shipping, unsold reserve, walk-away max,
 * starting discount %, buying rules, or private notes!
 */
function buildSellerOfferSheet(evaluation, {
  title = "Pokémon Card Offer",
  validDays = 3,
  offerAmountCents = null,
  offeredDate = new Date().toISOString().slice(0, 10),
} = {}) {
  const days = Number.isInteger(Number(validDays)) && Number(validDays) >= 1 && Number(validDays) <= 90 ? Number(validDays) : 3;
  // Default to starting offer, never exceeding maxPayCents
  const chosenOffer = offerAmountCents != null && Number.isFinite(Number(offerAmountCents))
    ? Math.min(evaluation.maxPayCents, Math.max(0, floorCents(Number(offerAmountCents))))
    : evaluation.startingOfferCents;

  const lines = (evaluation.cards || []).map((r) => ({
    name: r.item.name || "Unidentified card",
    set: r.item.set || "—",
    number: r.item.number || "—",
    version: r.item.graded
      ? `${r.item.slab?.company || "Graded"} ${r.item.slab?.grade || ""}${r.item.slab?.label ? ` (${r.item.slab.label})` : ""}`.trim()
      : (r.item.version || "Standard"),
    condition: r.item.graded ? "Graded" : r.conditionLabel,
    quantity: r.quantity,
    included: r.counted,
    statusNote: r.counted ? (r.isBulk ? "Bulk" : "Included") : "Not included (needs check)",
  }));

  const expiresDate = new Date(Date.parse(`${offeredDate}T12:00:00Z`) + days * 86400000).toISOString().slice(0, 10);

  return {
    type: "seller_offer_sheet",
    title: String(title || "Pokémon Card Offer").slice(0, 140),
    offeredDate,
    validDays: days,
    expiresDate,
    totalCards: evaluation.totalCards,
    totalOfferCents: chosenOffer,
    lines,
    plainText: [
      `${title}`,
      `Date: ${offeredDate} (Valid for ${days} day${days === 1 ? "" : "s"}, through ${expiresDate})`,
      `Total Cards: ${evaluation.totalCards}`,
      `Total Offer: $${(chosenOffer / 100).toFixed(2)}`,
      "",
      "Cards:",
      ...lines.map((l) => `- ${l.quantity}x ${l.name} (${l.set} #${l.number}, ${l.version}) — ${l.condition}${l.statusNote !== "Included" ? ` [${l.statusNote}]` : ""}`),
    ].join("\n"),
  };
}

/**
 * Private owner snapshot keeping full math, rules, and source prices/dates used that day.
 */
function buildPrivateOfferSnapshot(evaluation, { title = "Untitled collection", rules = {} } = {}) {
  return {
    type: "private_buy_offer_snapshot",
    title,
    capturedAt: evaluation.evaluatedAt,
    rulesUsed: structuredClone(rules),
    summary: {
      expectedGrossSaleCents: evaluation.expectedGrossSaleCents,
      expectedNetProceedsCents: evaluation.expectedNetProceedsCents,
      maxPayCents: evaluation.maxPayCents,
      startingOfferCents: evaluation.startingOfferCents,
      sellerAskingCents: evaluation.sellerAskingCents,
      profitAtAskingCents: evaluation.profitAtAskingCents,
      askingVerdict: evaluation.askingVerdict,
      offerReady: evaluation.offerReady,
    },
    warnings: evaluation.warnings,
    blockers: evaluation.blockers,
    missingPriceCards: evaluation.missingPriceCards,
    cards: evaluation.cards.map((r) => ({
      id: r.id,
      name: r.item.name,
      set: r.item.set,
      number: r.item.number,
      version: r.item.version,
      condition: r.condition,
      quantity: r.quantity,
      trustedPriceCents: r.baseMarketCents,
      selectedSource: r.item.priceCheck?.selectedSource || r.item.priceSource || null,
      breakdown: r.breakdown,
      offerTotalCents: r.offerTotalCents,
      isBulk: r.isBulk,
    })),
  };
}

/**
 * Part B (8): Spreads `actualPaidCents` proportionally across bought cards by value
 * using the largest-remainder method so allocated costs sum to `actualPaidCents` to the exact penny.
 */
function allocatePurchaseCost(evaluatedCards = [], actualPaidCents) {
  const paid = Math.max(0, Math.round(Number(actualPaidCents || 0)));
  const items = Array.isArray(evaluatedCards) ? evaluatedCards : [];
  if (!items.length) return [];

  // Weight each line by its offerTotalCents (falling back to expectedSaleTotalCents, then quantity).
  const weights = items.map((r) => Math.max(0, r.offerTotalCents || r.expectedSaleTotalCents || 0));
  let totalWeight = weights.reduce((s, w) => s + w, 0);
  const effectiveWeights = totalWeight > 0 ? weights : items.map((r) => Math.max(1, r.quantity || 1));
  totalWeight = effectiveWeights.reduce((s, w) => s + w, 0);

  const exact = effectiveWeights.map((w) => (paid * w) / totalWeight);
  const floors = exact.map((v) => Math.floor(v));
  let remainder = paid - floors.reduce((s, v) => s + v, 0);

  const remainders = exact
    .map((v, idx) => ({ idx, frac: v - floors[idx] }))
    .sort((a, b) => b.frac - a.frac);

  for (let i = 0; i < remainder; i++) {
    floors[remainders[i % remainders.length].idx] += 1;
  }

  return items.map((r, idx) => {
    const qty = Math.max(1, r.quantity || 1);
    const totalAllocated = floors[idx];
    return {
      id: r.id,
      name: r.item?.name || r.name || "Card",
      quantity: qty,
      allocatedTotalCents: totalAllocated,
      allocatedPerCardCents: Math.round(totalAllocated / qty),
      plannedNetSaleTotalCents: r.expectedNetSaleTotalCents || 0,
    };
  });
}

/**
 * Compares the original buy-offer plan against what the cards actually sold for.
 */
function comparePlanVsActual({
  plannedNetProceedsCents = 0,
  actualPaidCents = 0,
  realizedSales = [],
} = {}) {
  const paid = Math.max(0, Math.round(Number(actualPaidCents || 0)));
  const plannedNet = Math.max(0, Math.round(Number(plannedNetProceedsCents || 0)));
  const plannedProfitCents = plannedNet - paid;

  const sales = Array.isArray(realizedSales) ? realizedSales : [];
  const actualGrossSoldCents = sales.reduce((s, row) => s + Math.max(0, Math.round(Number(row.soldGrossCents || 0))), 0);
  const actualFeesAndShipCents = sales.reduce(
    (s, row) => s + Math.max(0, Math.round(Number(row.feesCents || 0))) + Math.max(0, Math.round(Number(row.shippingCents || 0))),
    0
  );
  const actualNetSoldCents = actualGrossSoldCents - actualFeesAndShipCents;
  const actualProfitSoFarCents = actualNetSoldCents - paid;
  const cardsSoldCount = sales.reduce((s, row) => s + Math.max(1, Number(row.quantity || 1)), 0);

  return {
    actualPaidCents: paid,
    plannedNetProceedsCents: plannedNet,
    plannedProfitCents,
    cardsSoldCount,
    actualGrossSoldCents,
    actualFeesAndShipCents,
    actualNetSoldCents,
    actualProfitSoFarCents,
    varianceVsPlanCents: actualProfitSoFarCents - plannedProfitCents,
    recoveredPct: paid > 0 ? Math.round((actualNetSoldCents / paid) * 1000) / 10 : null,
  };
}

module.exports = {
  CONDITIONS,
  CONDITION_LABELS,
  EMPTY_RULES,
  normalizeCondition,
  validateRules,
  detectDuplicateItems,
  calculateCardOffer,
  evaluateBuyOffer,
  buildSellerOfferSheet,
  buildPrivateOfferSnapshot,
  allocatePurchaseCost,
  comparePlanVsActual,
};

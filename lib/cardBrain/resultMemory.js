"use strict";

// Part 5: RESULT MEMORY.
// Compares what Buy Offer expected against what really happened:
// - Offer made, taken (bought) or refused (passed), what he actually paid
// - What each card sold for from his OWN real eBay sales via lib/ownSoldHistory.js
// - Days to sell and actual fees/shipping
// - Suggests changes to his buying rules, showing every backing sale.
//
// HARD RULES:
// - Real sales ONLY (`source === "owner_real_sale"` and real sold amount > 0).
// - Needs AT LEAST 10 real sales (`MIN_SALES_FOR_SUGGESTION = 10`) before making a suggestion.
// - NOTHING changes in buying rules until the owner explicitly taps YES.
// - Sold prices slot stays empty ("Sold prices: not connected"); this only reads his OWN eBay sales.

const { matchOwnSales } = require("../ownSoldHistory");
const { toCents } = require("../cardIntel/money");
const { emptySoldSlot } = require("../cardIntel/priceCheck");

const MIN_SALES_FOR_SUGGESTION = 10;

function daysBetween(startIso, endIso) {
  const a = Date.parse(startIso || "");
  const b = Date.parse(endIso || "");
  if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) return null;
  return Math.round((b - a) / 86400000);
}

/**
 * Matches bought cards from Buy Offers to the owner's own real eBay sales (from lib/ownSoldHistory.js).
 * Real data only: an item only matches if the owner actually sold it on eBay.
 */
function matchOffersToOwnEbaySales({ offers = [], ownSalesList = [] } = {}) {
  const matched = [];
  const usedSaleIds = new Set();

  for (const offer of (Array.isArray(offers) ? offers : [])) {
    if (!offer) continue;
    const status = String(offer.status || "draft");
    if (status === "passed" || status === "refused") {
      matched.push({
        offerId: offer.id,
        cardKey: `offer:${offer.id}`,
        cardTitle: offer.title || "Refused offer",
        offerStatus: "refused",
        offeredCents: offer.seller_sheet?.totalOfferCents ?? offer.private_snapshot?.summary?.startingOfferCents ?? null,
        actualPaidCents: null,
        expectedSaleCents: offer.private_snapshot?.summary?.expectedGrossSaleCents ?? null,
        expectedNetCents: offer.private_snapshot?.summary?.expectedNetProceedsCents ?? null,
        actualSoldCents: null,
        actualFeesCents: null,
        shippingCents: null,
        daysToSell: null,
        source: "owner_offer",
      });
      continue;
    }

    if (status !== "bought") continue;

    const boughtAt = offer.bought_at || offer.updated_at || null;
    const snapCards = Array.isArray(offer.private_snapshot?.cards) ? offer.private_snapshot.cards : [];
    const items = Array.isArray(offer.items) ? offer.items : [];

    for (const item of items) {
      const title = [item.name || item.player, item.set, item.number || item.cardNumber].filter(Boolean).join(" ").trim();
      if (!title) continue;
      const snap = snapCards.find((c) => c.id === item.id) || null;
      const expectedSaleCents = snap?.breakdown?.effectiveSaleCents ?? snap?.trustedPriceCents ?? item.trustedPriceCents ?? null;
      const expectedNetCents = snap?.breakdown?.netProceedsBeforeProfitCents ?? null;

      const hits = matchOwnSales(title, ownSalesList).filter((s) => {
        const sid = s.itemId || `${s.title}:${s.soldAt}:${s.price}`;
        return !usedSaleIds.has(sid);
      });

      if (hits.length) {
        const sale = hits[0];
        const sid = sale.itemId || `${sale.title}:${sale.soldAt}:${sale.price}`;
        usedSaleIds.add(sid);
        matched.push({
          offerId: offer.id,
          cardKey: item.catalogId || item.id || title,
          cardTitle: sale.title || title,
          condition: item.condition || snap?.condition || null,
          offerStatus: "sold",
          offeredCents: snap?.offerTotalCents ?? null,
          actualPaidCents: item.allocatedCostCents ?? null,
          expectedSaleCents,
          expectedNetCents,
          actualSoldCents: toCents(sale.price),
          actualFeesCents: sale.feesCents ?? null,
          shippingCents: sale.shippingCents ?? null,
          daysToSell: daysBetween(boughtAt, sale.soldAt),
          ebayItemId: sale.itemId || null,
          soldAt: sale.soldAt || null,
          boughtAt,
          source: "owner_real_sale",
        });
      }
    }
  }

  return matched;
}

/**
 * Summarizes real offer and sale outcomes (expected vs actual).
 */
function summarizeResultMemory(results = []) {
  const list = Array.isArray(results) ? results : [];
  const realSales = list.filter((r) => r && r.source === "owner_real_sale" && Number(r.actual_sold_cents ?? r.actualSoldCents) > 0);
  const boughtOffers = list.filter((r) => ["bought", "sold"].includes(String(r.offer_status ?? r.offerStatus)));
  const refusedOffers = list.filter((r) => String(r.offer_status ?? r.offerStatus) === "refused");

  const expectedTotalCents = realSales.reduce((s, r) => s + Math.max(0, Number(r.expected_sale_cents ?? r.expectedSaleCents ?? 0)), 0);
  const actualSoldTotalCents = realSales.reduce((s, r) => s + Math.max(0, Number(r.actual_sold_cents ?? r.actualSoldCents ?? 0)), 0);
  const actualFeesTotalCents = realSales.reduce((s, r) => s + Math.max(0, Number(r.actual_fees_cents ?? r.actualFeesCents ?? 0)), 0);
  const actualShippingTotalCents = realSales.reduce((s, r) => s + Math.max(0, Number(r.shipping_cents ?? r.shippingCents ?? 0)), 0);
  const days = realSales.map((r) => r.days_to_sell ?? r.daysToSell).filter((d) => Number.isFinite(Number(d)) && Number(d) >= 0).map(Number);
  const avgDaysToSell = days.length ? Math.round((days.reduce((a, b) => a + b, 0) / days.length) * 10) / 10 : null;

  return {
    totalRecords: list.length,
    realSalesCount: realSales.length,
    boughtCount: boughtOffers.length,
    refusedCount: refusedOffers.length,
    expectedTotalCents,
    actualSoldTotalCents,
    actualFeesTotalCents,
    actualShippingTotalCents,
    varianceCents: actualSoldTotalCents - expectedTotalCents,
    avgDaysToSell,
    soldSlot: emptySoldSlot(),
  };
}

function toEvidenceSale(r) {
  return {
    id: r.id || null,
    cardTitle: r.card_title ?? r.cardTitle ?? r.card_key ?? r.cardKey ?? "Card",
    ebayItemId: r.ebay_item_id ?? r.ebayItemId ?? null,
    soldAt: r.sold_at ?? r.soldAt ?? null,
    expectedSaleCents: Number(r.expected_sale_cents ?? r.expectedSaleCents ?? 0),
    actualSoldCents: Number(r.actual_sold_cents ?? r.actualSoldCents ?? 0),
    actualFeesCents: r.actual_fees_cents ?? r.actualFeesCents ?? null,
    shippingCents: r.shipping_cents ?? r.shippingCents ?? null,
    daysToSell: r.days_to_sell ?? r.daysToSell ?? null,
  };
}

/**
 * Generates suggested changes to buying rules strictly from >= 10 real sales per cohort.
 * NEVER mutates rules automatically — every suggestion waits for owner's explicit YES.
 */
function generateBuyingRuleSuggestions(results = [], currentRules = {}, { minSales = MIN_SALES_FOR_SUGGESTION } = {}) {
  const realSales = (Array.isArray(results) ? results : []).filter(
    (r) => r && r.source === "owner_real_sale" && Number(r.actual_sold_cents ?? r.actualSoldCents) > 0
  );

  const suggestions = [];
  const waitingForMoreSales = [];

  // 1. Cards expected under $2 (200 cents)
  const under2 = realSales.filter((r) => {
    const exp = Number(r.expected_sale_cents ?? r.expectedSaleCents ?? 0);
    return exp > 0 && exp < 200;
  });
  if (under2.length >= minSales) {
    const sumExp = under2.reduce((s, r) => s + Number(r.expected_sale_cents ?? r.expectedSaleCents ?? 0), 0);
    const sumAct = under2.reduce((s, r) => s + Number(r.actual_sold_cents ?? r.actualSoldCents ?? 0), 0);
    const diffPct = Math.round(((sumAct - sumExp) / sumExp) * 100);
    if (diffPct <= -15) {
      const lessPct = Math.abs(diffPct);
      const curThresh = currentRules?.bulkThresholdCents ?? null;
      const suggestedThresh = Math.max(200, Number(curThresh || 0));
      suggestions.push({
        ruleKey: "bulkThresholdCents",
        summary: `Cards under $2 sold for ${lessPct}% less than planned, ${under2.length} sales`,
        actionText: `Move cards under $${(suggestedThresh / 100).toFixed(2)} into bulk pricing instead of single-card pricing.`,
        currentValue: curThresh,
        suggestedValue: suggestedThresh,
        saleCount: under2.length,
        evidenceSales: under2.map(toEvidenceSale),
        status: "pending",
      });
    }
  } else if (under2.length > 0) {
    waitingForMoreSales.push({
      cohort: "cards_under_2",
      have: under2.length,
      need: minSales,
      note: `Cards under $2: have ${under2.length} real sale(s), need at least ${minSales} before suggesting a rule change.`,
    });
  }

  // 2. Actual selling fee % vs rule
  const withFees = realSales.filter((r) => Number(r.actual_fees_cents ?? r.actualFeesCents) >= 0 && (r.actual_fees_cents ?? r.actualFeesCents) != null);
  if (withFees.length >= minSales) {
    const sumSold = withFees.reduce((s, r) => s + Number(r.actual_sold_cents ?? r.actualSoldCents), 0);
    const sumFees = withFees.reduce((s, r) => s + Number(r.actual_fees_cents ?? r.actualFeesCents), 0);
    const actualFeePct = sumSold > 0 ? Math.round((sumFees / sumSold) * 1000) / 10 : null;
    const ruleFeePct = currentRules?.sellingFeePct != null ? Number(currentRules.sellingFeePct) : null;
    if (actualFeePct != null && (ruleFeePct == null || Math.abs(actualFeePct - ruleFeePct) >= 1.5)) {
      const roundedSuggest = Math.ceil(actualFeePct * 2) / 2;
      suggestions.push({
        ruleKey: "sellingFeePct",
        summary: `Actual selling fees averaged ${actualFeePct}% across ${withFees.length} sales${ruleFeePct != null ? ` (your rule is ${ruleFeePct}%)` : ""}`,
        actionText: `Update selling fee % to ${roundedSuggest}%.`,
        currentValue: ruleFeePct,
        suggestedValue: roundedSuggest,
        saleCount: withFees.length,
        evidenceSales: withFees.map(toEvidenceSale),
        status: "pending",
      });
    }
  } else if (withFees.length > 0) {
    waitingForMoreSales.push({
      cohort: "selling_fees",
      have: withFees.length,
      need: minSales,
      note: `Selling fees: have ${withFees.length} real sale(s) with fees, need at least ${minSales}.`,
    });
  }

  // 3. Actual shipping & supplies per order vs rule
  const withShip = realSales.filter((r) => Number(r.shipping_cents ?? r.shippingCents) >= 0 && (r.shipping_cents ?? r.shippingCents) != null);
  if (withShip.length >= minSales) {
    const avgShipCents = Math.round(withShip.reduce((s, r) => s + Number(r.shipping_cents ?? r.shippingCents), 0) / withShip.length);
    const ruleShipCents = currentRules?.shippingAndSuppliesCents != null ? Number(currentRules.shippingAndSuppliesCents) : null;
    if (ruleShipCents == null || Math.abs(avgShipCents - ruleShipCents) >= 25) {
      suggestions.push({
        ruleKey: "shippingAndSuppliesCents",
        summary: `Actual shipping & supplies averaged $${(avgShipCents / 100).toFixed(2)} across ${withShip.length} sales${ruleShipCents != null ? ` (your rule is $${(ruleShipCents / 100).toFixed(2)})` : ""}`,
        actionText: `Update shipping & supplies per order to $${(avgShipCents / 100).toFixed(2)}.`,
        currentValue: ruleShipCents,
        suggestedValue: avgShipCents,
        saleCount: withShip.length,
        evidenceSales: withShip.map(toEvidenceSale),
        status: "pending",
      });
    }
  } else if (withShip.length > 0) {
    waitingForMoreSales.push({
      cohort: "shipping_supplies",
      have: withShip.length,
      need: minSales,
      note: `Shipping & supplies: have ${withShip.length} real sale(s), need at least ${minSales}.`,
    });
  }

  // 4. Overall price realization vs planned
  const withExpected = realSales.filter((r) => Number(r.expected_sale_cents ?? r.expectedSaleCents ?? 0) >= 200);
  if (withExpected.length >= minSales) {
    const sumExp = withExpected.reduce((s, r) => s + Number(r.expected_sale_cents ?? r.expectedSaleCents), 0);
    const sumAct = withExpected.reduce((s, r) => s + Number(r.actual_sold_cents ?? r.actualSoldCents), 0);
    const diffPct = Math.round(((sumAct - sumExp) / sumExp) * 100);
    if (diffPct <= -15) {
      const lessPct = Math.abs(diffPct);
      const curCut = currentRules?.staleOrThinCutPct ?? 0;
      const suggestedCut = Math.min(50, Math.max(Number(curCut || 0) + 5, lessPct));
      suggestions.push({
        ruleKey: "staleOrThinCutPct",
        summary: `Cards $2 and up sold for ${lessPct}% less than planned, ${withExpected.length} sales`,
        actionText: `Raise extra cut to ${suggestedCut}% to protect your profit margin.`,
        currentValue: curCut,
        suggestedValue: suggestedCut,
        saleCount: withExpected.length,
        evidenceSales: withExpected.map(toEvidenceSale),
        status: "pending",
      });
    }
  } else if (withExpected.length > 0) {
    waitingForMoreSales.push({
      cohort: "cards_over_2",
      have: withExpected.length,
      need: minSales,
      note: `Cards $2+: have ${withExpected.length} real sale(s), need at least ${minSales}.`,
    });
  }

  return {
    minSalesRequired: minSales,
    realSalesCount: realSales.length,
    suggestions,
    waitingForMoreSales,
  };
}

const ALLOWED_RULE_KEYS = new Set([
  "sellingFeePct",
  "shippingAndSuppliesCents",
  "unsoldSharePct",
  "targetProfitPct",
  "minProfitPerCardCents",
  "bulkPriceCents",
  "bulkThresholdCents",
  "staleOrThinCutPct",
]);

/**
 * Applies a single buying-rule suggestion ONLY when the owner explicitly taps YES
 * and the suggestion is backed by at least 10 real sales.
 */
async function applyApprovedRuleSuggestion({
  suggestion,
  approvedByOwner = false,
  intelStore,
  brainStore,
} = {}) {
  if (approvedByOwner !== true) {
    throw new Error("Buying rules never change until you explicitly tap Yes.");
  }
  if (!suggestion || Number(suggestion.sale_count ?? suggestion.saleCount) < MIN_SALES_FOR_SUGGESTION) {
    throw new Error(`A buying rule suggestion requires at least ${MIN_SALES_FOR_SUGGESTION} real sales.`);
  }
  const key = String(suggestion.rule_key ?? suggestion.ruleKey ?? "");
  if (!ALLOWED_RULE_KEYS.has(key)) {
    throw new Error(`Unsupported buying rule key: ${key}`);
  }
  const val = suggestion.suggested_value ?? suggestion.suggestedValue;
  if (val === null || val === undefined || !Number.isFinite(Number(val))) {
    throw new Error("Suggested rule value must be a real number.");
  }

  const current = await intelStore.getRules();
  const nextRules = { ...(current.rules || {}), [key]: Number(val) };
  const savedRules = await intelStore.saveRules({ rules: nextRules, gradingFees: current.gradingFees || {} });

  if (brainStore && suggestion.id) {
    await brainStore.updateRuleSuggestionStatus(suggestion.id, "approved");
  }

  return {
    ok: true,
    ruleKey: key,
    newValue: Number(val),
    rules: savedRules.rules || nextRules,
  };
}

module.exports = {
  MIN_SALES_FOR_SUGGESTION,
  ALLOWED_RULE_KEYS,
  matchOffersToOwnEbaySales,
  summarizeResultMemory,
  generateBuyingRuleSuggestions,
  applyApprovedRuleSuggestion,
};

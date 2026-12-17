"use strict";

// Part C (1 & 2): Multi-source price check module, shared by Set Intelligence and Buy Offer.
//
// HARD RULES:
// - Real data only. Missing -> "not available" and why.
// - TCGCSV and TCGdex carry the SAME TCGplayer number -> counted as ONE source, never two.
// - Cardmarket (from TCGdex) is in EUR; displayed in EUR and converted to USD ONLY with a
//   dated official FX rate. Never mixed with USD silently.
// - eBay Browse API (`lib/cardPricingEbay.js`) is labelled "asking", NEVER "sold".
//   An asking price can LOWER an offer, NEVER raise it.
// - PriceCharting (`lib/cardPricing.js`) is used ONLY when PRICECHARTING_API_TOKEN is already set.
// - eBay sold-comps slot stays empty: "Sold prices: not connected". Never scrape.
// - Never average/blend different price kinds (market, asking, sold, typed) into one made-up average.
// - Offer uses the LOWEST trusted USD price for the same card, version, and condition, and names it.
// - One source failing NEVER stops the rest.

const { toCents, convertEurToUsdCents } = require("./money");
const { getCardValuation: getPriceChartingValuation } = require("../cardPricing");
const { getCardValuation: getEbayAskingValuation } = require("../cardPricingEbay");
const { normalizeCompany, normalizeGrade, exactGradedQuotes } = require("./slab");

const PRICE_KINDS = Object.freeze(["market", "asking", "sold", "typed"]);
const DEFAULT_STALE_DAYS = 7;

function slotStatus({
  id,
  label,
  status,
  kind = null,
  currency = "USD",
  cents = null,
  eurCents = null,
  fx = null,
  updatedAt = null,
  listingsCount = null,
  conditionStated = null,
  confidence = null,
  reason = null,
  link = null,
  feeds = null,
  productId = null,
  graded = null,
  extra = null,
}) {
  return {
    id,
    label,
    status, // "ok" | "not_connected" | "not_available" | "error"
    kind, // "market" | "asking" | "sold" | "typed" | null
    currency,
    cents: cents == null ? null : Math.round(Number(cents)),
    eurCents: eurCents == null ? null : Math.round(Number(eurCents)),
    fx,
    updatedAt: updatedAt || null,
    listingsCount: listingsCount == null ? null : Number(listingsCount),
    conditionStated: conditionStated || "Source does not state condition",
    confidence: confidence || null,
    reason: reason || null,
    link: link || null,
    feeds: feeds || null,
    productId: productId ?? null,
    graded: graded || null,
    ...(extra ? { extra } : {}),
  };
}

/**
 * Combines TCGCSV and TCGdex TCGplayer market prices into ONE canonical source slot.
 * Because both feeds report TCGplayer's market price for the same product, they NEVER
 * count as two independent sources.
 */
function buildTcgplayerSlot({ tcgcsv = null, tcgdex = null } = {}) {
  const feeds = [];
  const csvCents = tcgcsv?.marketPrice != null ? toCents(tcgcsv.marketPrice) : (tcgcsv?.cents ?? null);
  const dexCents = tcgdex?.marketPrice != null ? toCents(tcgdex.marketPrice) : (tcgdex?.cents ?? null);

  if (tcgcsv?.error) feeds.push({ feed: "TCGCSV", status: "error", reason: tcgcsv.error });
  else if (csvCents != null) feeds.push({ feed: "TCGCSV", status: "ok", cents: csvCents, updatedAt: tcgcsv.updatedAt || null });

  if (tcgdex?.error) feeds.push({ feed: "TCGdex", status: "error", reason: tcgdex.error });
  else if (dexCents != null) feeds.push({ feed: "TCGdex", status: "ok", cents: dexCents, updatedAt: tcgdex.updatedAt || null });

  // Prefer the fresher feed when both are present, or whichever is available.
  // Both represent the exact same TCGplayer market price, so only ONE slot is emitted.
  let chosen = null;
  let chosenFeed = null;
  if (csvCents != null && dexCents != null) {
    const csvTime = Date.parse(tcgcsv.updatedAt || "");
    const dexTime = Date.parse(tcgdex.updatedAt || "");
    if (Number.isFinite(dexTime) && (!Number.isFinite(csvTime) || dexTime > csvTime)) {
      chosen = { cents: dexCents, updatedAt: tcgdex.updatedAt || null, productId: tcgdex.productId ?? tcgcsv.productId ?? null, conditionStated: tcgdex.conditionStated };
      chosenFeed = "TCGdex (same TCGplayer feed as TCGCSV)";
    } else {
      chosen = { cents: csvCents, updatedAt: tcgcsv.updatedAt || null, productId: tcgcsv.productId ?? tcgdex.productId ?? null, conditionStated: tcgcsv.conditionStated };
      chosenFeed = "TCGCSV (same TCGplayer feed as TCGdex)";
    }
  } else if (csvCents != null) {
    chosen = { cents: csvCents, updatedAt: tcgcsv.updatedAt || null, productId: tcgcsv.productId ?? null, conditionStated: tcgcsv.conditionStated };
    chosenFeed = "TCGCSV";
  } else if (dexCents != null) {
    chosen = { cents: dexCents, updatedAt: tcgdex.updatedAt || null, productId: tcgdex.productId ?? null, conditionStated: tcgdex.conditionStated };
    chosenFeed = "TCGdex";
  }

  if (!chosen) {
    const hadError = Boolean(tcgcsv?.error || tcgdex?.error);
    return slotStatus({
      id: "tcgplayer_market",
      label: "TCGplayer market price",
      status: hadError ? "error" : "not_available",
      kind: "market",
      reason: hadError
        ? [tcgcsv?.error, tcgdex?.error].filter(Boolean).join("; ")
        : "No TCGplayer market price reported for this card and version.",
      feeds,
    });
  }

  const lowCents = tcgcsv?.lowPrice != null ? toCents(tcgcsv.lowPrice) : (tcgdex?.lowPrice != null ? toCents(tcgdex.lowPrice) : null);
  return slotStatus({
    id: "tcgplayer_market",
    label: `TCGplayer market price (${chosenFeed})`,
    status: "ok",
    kind: "market",
    currency: "USD",
    cents: chosen.cents,
    updatedAt: chosen.updatedAt,
    listingsCount: null,
    conditionStated: chosen.conditionStated || "Source does not state condition",
    confidence: "single_feed_deduped",
    productId: chosen.productId,
    feeds,
    extra: lowCents != null ? { lowestListingCents: lowCents } : null,
  });
}

/**
 * Cardmarket (from TCGdex) is always stored in EUR.
 * Converted to USD ONLY if an explicit dated official rate is provided.
 */
function buildCardmarketSlot({ cardmarket = null, eurUsdRate = null } = {}) {
  if (!cardmarket) {
    return slotStatus({
      id: "cardmarket",
      label: "Cardmarket (Europe)",
      status: "not_available",
      kind: "market",
      currency: "EUR",
      reason: "TCGdex has no Cardmarket price for this card.",
    });
  }
  if (cardmarket.error) {
    return slotStatus({
      id: "cardmarket",
      label: "Cardmarket (Europe)",
      status: "error",
      kind: "market",
      currency: "EUR",
      reason: String(cardmarket.error),
    });
  }
  const rawEur = cardmarket.trend ?? cardmarket.avg ?? cardmarket.averageSellPrice ?? cardmarket.price ?? null;
  const eurCents = rawEur != null ? toCents(rawEur) : (cardmarket.eurCents ?? null);
  if (eurCents == null || eurCents <= 0) {
    return slotStatus({
      id: "cardmarket",
      label: "Cardmarket (Europe)",
      status: "not_available",
      kind: "market",
      currency: "EUR",
      reason: "Cardmarket returned no price for this card.",
    });
  }
  const converted = convertEurToUsdCents(eurCents, eurUsdRate);
  return slotStatus({
    id: "cardmarket",
    label: "Cardmarket (Europe, EUR)",
    status: "ok",
    kind: "market",
    currency: converted ? "USD" : "EUR",
    cents: converted ? converted.usdCents : null,
    eurCents,
    fx: converted ? { rate: converted.rate, date: converted.date, source: converted.source } : null,
    updatedAt: cardmarket.updated || cardmarket.updatedAt || null,
    conditionStated: "Source does not state condition (European market)",
    confidence: converted ? "fx_converted" : "eur_only",
    reason: converted
      ? `Converted from €${(eurCents / 100).toFixed(2)} using ${converted.source} rate ${converted.rate} (${converted.date}).`
      : "Shown in euros only — no dated official EUR/USD rate supplied, so not mixed with USD prices.",
  });
}

function buildTypedSlot(typed = null) {
  if (!typed) {
    return slotStatus({
      id: "typed",
      label: "Your typed price",
      status: "not_available",
      kind: "typed",
      reason: "No manual price entered.",
    });
  }
  const cents = typed.cents != null ? Math.round(Number(typed.cents)) : toCents(typed.amount ?? typed.price);
  const link = typeof typed.link === "string" ? typed.link.trim() : "";
  const date = typeof typed.date === "string" ? typed.date.trim() : "";
  if (cents == null || cents <= 0 || !link || !date) {
    return slotStatus({
      id: "typed",
      label: "Your typed price",
      status: "not_available",
      kind: "typed",
      reason: "A typed price requires an amount above $0, a source link, and a date.",
    });
  }
  return slotStatus({
    id: "typed",
    label: typed.label || "Your typed price",
    status: "ok",
    kind: "typed",
    currency: typed.currency || "USD",
    cents: (typed.currency || "USD") === "USD" ? cents : null,
    eurCents: typed.currency === "EUR" ? cents : null,
    updatedAt: date,
    link,
    conditionStated: typed.condition || "Owner-entered",
    confidence: "owner_typed",
    graded: typed.graded || null,
  });
}

function emptySoldSlot() {
  return slotStatus({
    id: "sold_comps",
    label: "Sold prices",
    status: "not_connected",
    kind: "sold",
    reason: "Sold prices: not connected",
  });
}

async function fetchEbayAskingSlot({ fields, ebayToken = null, ebayClient = getEbayAskingValuation, fetchImpl = fetch } = {}) {
  if (!ebayToken) {
    return slotStatus({
      id: "ebay_asking",
      label: "eBay asking prices (NOT sold)",
      status: "not_connected",
      kind: "asking",
      reason: "EBAY_APP_TOKEN is not configured.",
    });
  }
  try {
    const val = await ebayClient({ fields, apiToken: ebayToken, fetchImpl });
    if (!val || val.status === "insufficient" || val.market == null) {
      return slotStatus({
        id: "ebay_asking",
        label: "eBay asking prices (NOT sold)",
        status: "not_available",
        kind: "asking",
        updatedAt: val?.fetchedAt || null,
        reason: val?.explanation || "No confident matching eBay active listings found.",
      });
    }
    return slotStatus({
      id: "ebay_asking",
      label: "eBay asking prices (NOT sold)",
      status: "ok",
      kind: "asking",
      currency: "USD",
      cents: toCents(val.market),
      updatedAt: val.fetchedAt || null,
      listingsCount: val.matchedListing?.corroboratingListings ?? null,
      conditionStated: fields?.graded ? `${fields.gradingCompany} ${fields.grade}` : "Source does not state uniform raw condition (active listings)",
      confidence: val.confidenceScore >= 80 ? "medium" : "low",
      extra: { lowCents: toCents(val.low), highCents: toCents(val.high) },
    });
  } catch (err) {
    return slotStatus({
      id: "ebay_asking",
      label: "eBay asking prices (NOT sold)",
      status: "error",
      kind: "asking",
      reason: `eBay asking lookup failed: ${String(err?.message || "network error").slice(0, 160)}`,
    });
  }
}

async function fetchPriceChartingSlot({ fields, priceChartingToken = null, priceChartingClient = getPriceChartingValuation, fetchImpl = fetch } = {}) {
  if (!priceChartingToken) {
    return slotStatus({
      id: "pricecharting",
      label: "PriceCharting market estimate",
      status: "not_connected",
      kind: "market",
      reason: "PriceCharting is not connected (optional — no token configured).",
    });
  }
  try {
    const val = await priceChartingClient({ fields, apiToken: priceChartingToken, fetchImpl });
    if (!val || val.status === "insufficient" || val.market == null) {
      return slotStatus({
        id: "pricecharting",
        label: "PriceCharting market estimate",
        status: "not_available",
        kind: "market",
        updatedAt: val?.fetchedAt || null,
        reason: val?.explanation || "No exact match on PriceCharting.",
      });
    }
    return slotStatus({
      id: "pricecharting",
      label: "PriceCharting market estimate (NOT sold)",
      status: "ok",
      kind: "market",
      currency: "USD",
      cents: toCents(val.market),
      updatedAt: val.fetchedAt || null,
      conditionStated: val.matchedProduct?.priceTier || "Source does not state condition",
      confidence: val.confidenceScore >= 75 ? "medium" : "low",
    });
  } catch (err) {
    return slotStatus({
      id: "pricecharting",
      label: "PriceCharting market estimate",
      status: "error",
      kind: "market",
      reason: `PriceCharting lookup failed: ${String(err?.message || "network error").slice(0, 160)}`,
    });
  }
}

function isStale(updatedAt, nowMs = Date.now(), staleDays = DEFAULT_STALE_DAYS) {
  if (!updatedAt) return true;
  const parsed = Date.parse(updatedAt);
  if (!Number.isFinite(parsed)) return true;
  return (nowMs - parsed) > staleDays * 24 * 60 * 60 * 1000;
}

/**
 * Compares all price sources side-by-side without blending different price kinds or currencies.
 * Selects the LOWEST trusted USD price for the same card/version/condition.
 *
 * Rules enforced:
 * - TCGplayer market (TCGCSV + TCGdex) is already ONE slot.
 * - EUR-only Cardmarket is NEVER mixed with USD.
 * - Asking prices can LOWER the offer price, NEVER raise it.
 * - A gap above `maxGapPercent` flags `needsCheck: true` and `blocksOffer: true`.
 * - Graded cards NEVER use raw prices and NEVER swap companies or grades.
 */
function comparePriceSources(slots = [], {
  maxGapPercent = null,
  graded = null, // { company, grade, label } when pricing a graded slab
  nowMs = Date.now(),
  staleDays = DEFAULT_STALE_DAYS,
} = {}) {
  const list = Array.isArray(slots) ? slots.filter(Boolean) : [];
  const wantCompany = graded?.company ? normalizeCompany(graded.company) : null;
  const wantGrade = graded?.grade ? normalizeGrade(graded.grade) : null;
  const wantLabel = graded?.label || null;

  // Filter usable USD slots that match the exact graded/raw target.
  const usableUsd = list.filter((slot) => {
    if (slot.status !== "ok") return false;
    if (slot.currency !== "USD" || slot.cents == null || slot.cents <= 0) return false;
    if (wantCompany && wantGrade) {
      // Strictly require same company, same grade, and same label.
      if (!slot.graded) return false;
      return exactGradedQuotes([{ ...slot.graded, cents: slot.cents }], {
        company: wantCompany,
        grade: wantGrade,
        label: wantLabel,
      }).length > 0;
    }
    // Raw card must never use a graded price.
    if (slot.graded) return false;
    return true;
  });

  // Separate non-asking anchors (market, sold, typed) from asking prices.
  const anchorSources = usableUsd.filter((s) => s.kind !== "asking");
  const askingSources = usableUsd.filter((s) => s.kind === "asking");

  // Compute source agreement / gap across all usable USD sources.
  let agreement = "no_price";
  let gapPercent = null;
  let lowestCents = null;
  let highestCents = null;

  if (usableUsd.length === 1) {
    agreement = "only_one_source";
    gapPercent = 0;
    lowestCents = usableUsd[0].cents;
    highestCents = usableUsd[0].cents;
  } else if (usableUsd.length >= 2) {
    const prices = usableUsd.map((s) => s.cents);
    lowestCents = Math.min(...prices);
    highestCents = Math.max(...prices);
    gapPercent = lowestCents > 0 ? Math.round(((highestCents - lowestCents) / lowestCents) * 1000) / 10 : 100;
    const agreeThreshold = maxGapPercent != null && Number.isFinite(Number(maxGapPercent)) ? Number(maxGapPercent) : 15;
    agreement = gapPercent <= agreeThreshold ? "agree" : "differ";
  }

  // Select the LOWEST trusted USD price for the offer:
  // - If we have anchor sources (market/sold/typed), find lowest anchor.
  // - An asking price can LOWER that offer price, NEVER raise it.
  // - If ONLY asking exists (no market/sold/typed anchor), asking alone NEVER creates a trusted
  //   anchor automatically; it is returned with `askingOnly: true` and `trustedOfferCents: null`
  //   unless the owner explicitly confirms/types a price!
  let selectedSource = null;
  let trustedOfferCents = null;
  let askingLowered = false;
  let askingIgnoredHigher = false;
  let askingOnly = false;

  if (anchorSources.length > 0) {
    const lowestAnchor = [...anchorSources].sort((a, b) => a.cents - b.cents)[0];
    selectedSource = lowestAnchor;
    trustedOfferCents = lowestAnchor.cents;

    if (askingSources.length > 0) {
      const lowestAsking = [...askingSources].sort((a, b) => a.cents - b.cents)[0];
      if (lowestAsking.cents < lowestAnchor.cents) {
        selectedSource = lowestAsking;
        trustedOfferCents = lowestAsking.cents;
        askingLowered = true;
      } else if (lowestAsking.cents > lowestAnchor.cents) {
        askingIgnoredHigher = true;
      }
    }
  } else if (askingSources.length > 0) {
    askingOnly = true;
  }

  const gapLimit = maxGapPercent != null && Number.isFinite(Number(maxGapPercent)) && Number(maxGapPercent) > 0
    ? Number(maxGapPercent)
    : null;
  const gapTooLarge = Boolean(gapLimit !== null && gapPercent !== null && usableUsd.length >= 2 && gapPercent > gapLimit);

  const stale = selectedSource ? isStale(selectedSource.updatedAt, nowMs, staleDays) : false;

  return {
    sources: list,
    usableUsdCount: usableUsd.length,
    agreement, // "no_price" | "only_one_source" | "agree" | "differ"
    gapPercent,
    lowestUsdCents: lowestCents,
    highestUsdCents: highestCents,
    trustedOfferCents,
    selectedSource: selectedSource
      ? {
          id: selectedSource.id,
          label: selectedSource.label,
          kind: selectedSource.kind,
          cents: selectedSource.cents,
          updatedAt: selectedSource.updatedAt,
          conditionStated: selectedSource.conditionStated,
        }
      : null,
    askingLowered,
    askingIgnoredHigher,
    askingOnly,
    stale,
    needsCheck: gapTooLarge || askingOnly,
    blocksOffer: gapTooLarge || askingOnly,
    blockReason: gapTooLarge
      ? `Sources differ by ${gapPercent}% (limit ${gapLimit}%). Check prices before offering.`
      : askingOnly
        ? "Only asking prices were found (no market, sold, or typed anchor). Asking prices alone cannot set an offer."
        : null,
    soldSlot: list.find((s) => s.id === "sold_comps") || emptySoldSlot(),
    // Never produce a blended average across different kinds.
    blendedAverageCents: null,
  };
}

/**
 * End-to-end multi-source price check with fault isolation:
 * one failing provider NEVER stops the rest from returning.
 */
async function checkCardPrices({
  fields = {},
  tcgcsv = null,
  tcgdex = null,
  cardmarket = null,
  eurUsdRate = null,
  typed = null,
  ebayToken = process.env.EBAY_APP_TOKEN || null,
  priceChartingToken = process.env.PRICECHARTING_API_TOKEN || null,
  ebayClient = getEbayAskingValuation,
  priceChartingClient = getPriceChartingValuation,
  extraProviders = [],
  maxGapPercent = null,
  graded = null,
  fetchImpl = fetch,
  nowMs = Date.now(),
} = {}) {
  const slots = [];

  // 1. TCGplayer market (TCGCSV + TCGdex deduped as ONE source) — raw cards only.
  if (!graded) {
    slots.push(buildTcgplayerSlot({ tcgcsv, tcgdex }));
    slots.push(buildCardmarketSlot({ cardmarket, eurUsdRate }));
  }

  // 2. eBay asking, PriceCharting (only if token exists), and any extra provider slots run in parallel with full fault isolation.
  const asyncTasks = [
    fetchEbayAskingSlot({ fields: graded ? { ...fields, graded: true, gradingCompany: graded.company, grade: graded.grade } : { ...fields, graded: false }, ebayToken, ebayClient, fetchImpl })
      .then((slot) => (graded && slot.status === "ok" ? { ...slot, graded: { company: graded.company, grade: graded.grade, label: graded.label || null } } : slot)),
    fetchPriceChartingSlot({ fields: graded ? { ...fields, graded: true, gradingCompany: graded.company, grade: graded.grade } : { ...fields, graded: false }, priceChartingToken, priceChartingClient, fetchImpl })
      .then((slot) => (graded && slot.status === "ok" ? { ...slot, graded: { company: graded.company, grade: graded.grade, label: graded.label || null } } : slot)),
    ...(Array.isArray(extraProviders) ? extraProviders : []).map(async (provider) => {
      try {
        const res = await provider.fetch({ fields, graded, fetchImpl });
        return slotStatus({ id: provider.id || "custom", label: provider.label || "Custom source", ...res });
      } catch (err) {
        return slotStatus({
          id: provider.id || "custom",
          label: provider.label || "Custom source",
          status: "error",
          reason: String(err?.message || "provider failed").slice(0, 160),
        });
      }
    }),
  ];

  const settled = await Promise.allSettled(asyncTasks);
  for (const outcome of settled) {
    if (outcome.status === "fulfilled" && outcome.value) slots.push(outcome.value);
    else if (outcome.status === "rejected") {
      slots.push(slotStatus({ id: "provider_error", label: "External source", status: "error", reason: String(outcome.reason?.message || "failed").slice(0, 160) }));
    }
  }

  // 3. Owner-typed price (with required link and date)
  if (typed) slots.push(buildTypedSlot(typed));

  // 4. Sold prices slot (always present, stays empty / "Sold prices: not connected" unless a real connected sold provider populated it)
  if (!slots.some((s) => s.id === "sold_comps")) {
    slots.push(emptySoldSlot());
  }

  return comparePriceSources(slots, { maxGapPercent, graded, nowMs });
}

module.exports = {
  PRICE_KINDS,
  DEFAULT_STALE_DAYS,
  slotStatus,
  buildTcgplayerSlot,
  buildCardmarketSlot,
  buildTypedSlot,
  emptySoldSlot,
  isStale,
  comparePriceSources,
  checkCardPrices,
};

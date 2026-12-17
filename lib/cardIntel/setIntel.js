"use strict";

// Part A: Set Intelligence & Rip-or-Resell pure math and catalog logic.
// All money in integer cents. Real data only — never invents prices or pull rates.

const { normalizeName, normalizeNumber, groupsForSet, isSealed, marketPrice, productNumber } = require("../cardValue/match");
const { toCents, floorCents, ceilCents, percentCeilCents } = require("./money");

// Reviewed pack-count table by standard Pokemon TCG product type, with source.
// Ambiguous types (e.g. Elite Trainer Box: 8 in SWSH, 9 in SV/ME, 11 in Pokemon Center ETB;
// Collection Boxes: 3-6 packs) are intentionally NOT guessed unless stated in the product's own text.
const REVIEWED_PACK_TABLE = Object.freeze([
  {
    type: "Booster Box",
    pattern: /\bbooster\s+(?:display\s+)?box\b/i,
    exclude: /\b(?:half|18|case|build\s*&\s*battle|japanese|korean)\b/i,
    packs: 36,
    source: "Standard English Pokémon TCG Booster Display Box (36 packs, Pokémon Company International product spec)",
  },
  {
    type: "Booster Bundle",
    pattern: /\bbooster\s+bundle\b/i,
    exclude: /\b(?:display|case)\b/i,
    packs: 6,
    source: "Standard English Pokémon TCG Booster Bundle (6 packs, Pokémon Company International product spec)",
  },
  {
    type: "Single Booster Pack",
    pattern: /\b(?:sleeved\s+)?booster\s+pack\b/i,
    exclude: /\b(?:art\s*set|bundle|box|case|blister|checklane|\d+\s*-?\s*pack)\b/i,
    packs: 1,
    source: "Single Pokémon TCG Booster Pack (1 pack)",
  },
  {
    type: "Checklane Blister",
    pattern: /\b(?:checklane|single[\s-]+pack)\s+blister\b/i,
    exclude: /\b(?:3|three|2|two)\s*-?\s*pack\b/i,
    packs: 1,
    source: "Standard Pokémon TCG Checklane Blister (1 pack + promo)",
  },
  {
    type: "Build & Battle Box",
    pattern: /\bbuild\s*(?:&|and)\s*battle\s+box\b/i,
    exclude: /\bstadium\b/i,
    packs: 4,
    source: "Standard Pokémon TCG Build & Battle Box (4 packs + 40-card deck)",
  },
  {
    type: "Mini Tin",
    pattern: /\bmini\s+tin\b/i,
    exclude: /\bdisplay\b/i,
    packs: 2,
    source: "Standard Pokémon TCG Mini Tin (2 packs, often multi-set)",
    multiSetLikely: true,
  },
]);

const MULTI_SET_PATTERN = /\b(?:multi[\s-]?set|assorted\s+packs?|various\s+sets?|mini\s+tin|collector\s+chest|lunchbox|poke\s*ball\s+tin|poké\s*ball\s+tin|premier\s+ball|mystery\s+(?:box|pack|power)|super\s+premium|ultra[\s-]premium|collection\s+box|ex\s+box|v\s+box|tin\b)\b/i;
const CODE_CARD_PATTERN = /\bcode\s+card\b|\bptcgl\b|\bonline\s+code\b/i;
const SPECIAL_VARIANT_PATTERN = /\b(?:staff|prerelease|pre-release|pokemon\s+center|cosmos|stamped|world\s+championship|deck\s+exclusiv|promo|league|prize\s+pack|1st\s+edition|shadowless|master\s+ball|poke\s+ball)\b/i;

function extendedValue(product, names) {
  const entries = Array.isArray(product?.extendedData) ? product.extendedData : [];
  const wanted = names.map(normalizeName);
  const entry = entries.find((row) => wanted.includes(normalizeName(row.name || row.displayName)));
  const value = entry?.value ?? entry?.displayValue;
  return value == null ? null : String(value).trim() || null;
}

function productUpc(product) {
  const raw = product?.upc || extendedValue(product, ["UPC", "Barcode", "EAN", "GTIN"]);
  if (!raw) return null;
  const digits = String(raw).replace(/\D+/g, "");
  return digits.length >= 8 && digits.length <= 14 ? digits : null;
}

function isSealedCatalogProduct(product) {
  if (!product) return false;
  if (CODE_CARD_PATTERN.test(String(product.name || ""))) return false;
  if (isSealed(product)) return true;
  if (productUpc(product)) return true;
  return /\b(?:blister|etb|tin|chest|bundle|stadium|build\s*&\s*battle|booster|sleeve|binder\s+collection|poster\s+collection|tech\s+sticker)\b/i.test(String(product.name || ""));
}

function isCodeCard(product) {
  return CODE_CARD_PATTERN.test(String(product?.name || ""));
}

/**
 * Extracts product type, pack count (with source), multi-set flag, and promo cards
 * from the product's own text or the small reviewed table. Never invents a pack count.
 */
function parseSealedProductDetails(product, { promoPriceMap = {}, manualPackCount = null } = {}) {
  const name = String(product?.name || product?.productName || "").trim();
  const description = String(extendedValue(product, ["Description", "Product Details", "Contents"]) || product?.description || "").trim();
  const combined = `${name} ${description}`.trim();

  // 1. Pack count from the product's own words first
  let packCount = null;
  let packCountSource = null;
  let productType = product?.productType || null;
  let isMultiSet = MULTI_SET_PATTERN.test(combined);

  const explicitPackMatch =
    combined.match(/\b(\d{1,3})\s*-?\s*pack\s+blister\b/i) ||
    combined.match(/\b(\d{1,3})\s+(?:pok[eé]mon\s+tcg\s+)?booster\s+packs?\b/i) ||
    combined.match(/\bincludes?\s+(\d{1,3})\s+packs?\b/i) ||
    combined.match(/\b(\d{1,3})\s*-?\s*pack\b/i);

  if (explicitPackMatch) {
    const n = Number(explicitPackMatch[1]);
    if (Number.isInteger(n) && n > 0 && n <= 216) {
      packCount = n;
      packCountSource = `Read from product text ("${explicitPackMatch[0]}")`;
    }
  }

  // 2. Fallback to small reviewed table by product type
  for (const row of REVIEWED_PACK_TABLE) {
    if (row.pattern.test(name) && (!row.exclude || !row.exclude.test(name))) {
      if (!productType) productType = row.type;
      if (packCount == null) {
        packCount = row.packs;
        packCountSource = row.source;
      }
      if (row.multiSetLikely) isMultiSet = true;
      break;
    }
  }

  if (!productType) {
    if (/\b3\s*-?\s*pack\s+blister\b/i.test(name)) productType = "3-Pack Blister";
    else if (/\bblister\b/i.test(name)) productType = "Blister Pack";
    else if (/\belite\s+trainer\s+box|\betb\b/i.test(name)) productType = "Elite Trainer Box";
    else if (/\bbooster\s+bundle\b/i.test(name)) productType = "Booster Bundle";
    else if (/\bbooster\s+box\b/i.test(name)) productType = "Booster Box";
    else if (/\btin\b/i.test(name)) productType = "Tin";
    else if (/\bcollection\b/i.test(name)) productType = "Collection Box";
    else productType = "Sealed Product";
  }

  // Manual override when the owner explicitly typed pack count
  if (manualPackCount != null && Number.isInteger(Number(manualPackCount)) && Number(manualPackCount) > 0) {
    packCount = Number(manualPackCount);
    packCountSource = "Typed by you";
  }

  // Explicit multi-set clues in description
  if (/\b(?:each\s+from|assorted|multiple\s+sets|different\s+expansions)\b/i.test(combined)) {
    isMultiSet = true;
  }

  // 3. Promo card extraction — ALWAYS kept separate from pack pulls!
  const promoNames = new Set();
  if (Array.isArray(product?.promoCards)) {
    for (const p of product.promoCards) if (String(p || "").trim()) promoNames.add(String(p).trim());
  }
  const bracketMatch = name.match(/\[([^\]]+)\]/g) || [];
  for (const b of bracketMatch) {
    const inner = b.slice(1, -1).trim();
    if (inner && !/^(?:display|case|set of \d+|code|english|sealed)$/i.test(inner)) {
      promoNames.add(inner);
    }
  }
  const withPromoMatch = combined.match(/\b(?:with|featuring|includes?)\s+(?:a\s+|1\s+)?(?:foil\s+|holo\s+)?([A-Z][A-Za-z0-9' -]{1,32}?)\s+promo\b/i);
  if (withPromoMatch) promoNames.add(withPromoMatch[1].trim());

  const promoCards = [...promoNames].map((promoName) => {
    const key = normalizeName(promoName);
    const knownCents = promoPriceMap[key] ?? promoPriceMap[promoName] ?? null;
    const hasPrice = knownCents != null && Number.isFinite(Number(knownCents)) && Number(knownCents) > 0;
    return {
      name: promoName,
      countedAsPackPull: false,
      exactPriceCents: hasPrice ? Math.round(Number(knownCents)) : null,
      addedToValue: hasPrice,
      note: hasPrice
        ? "Promo card shown separately (never counted as pulled from packs)."
        : "Promo card shown separately — exact promo price not available, so $0 added.",
    };
  });

  const knownPromoTotalCents = promoCards.reduce((sum, p) => sum + (p.addedToValue ? p.exactPriceCents : 0), 0);

  return {
    productType,
    packCount,
    packCountSource: packCount != null ? packCountSource : "Not stated — enter pack count manually",
    needsPackCountInput: packCount == null,
    isMultiSet,
    multiSetNote: isMultiSet ? "Multi-set product: packs may come from more than one set." : null,
    promoCards,
    knownPromoTotalCents,
  };
}

/**
 * Matches a sealed product by UPC (certain match) or by set name + product name/type.
 * Never guesses: if >1 set or >1 sealed product fits, returns `status: "needs_pick"` with real choices.
 */
function matchSealedProduct({
  upc = null,
  setName = null,
  productQuery = null,
  productType = null,
  groups = [],
  productsByGroup = {},
  pricesByGroup = {},
} = {}) {
  const cleanDigits = upc ? String(upc).replace(/\D+/g, "") : null;

  const enrichProduct = (group, product) => {
    const groupId = group.groupId ?? group.id;
    const prices = pricesByGroup[String(groupId)] || [];
    const priceRows = prices.filter((row) => String(row.productId) === String(product.productId ?? product.id));
    const bestRow = priceRows.find((r) => marketPrice(r) != null) || priceRows[0] || null;
    const market = bestRow ? marketPrice(bestRow) : null;
    const low = bestRow?.lowPrice != null && Number.isFinite(Number(bestRow.lowPrice)) && Number(bestRow.lowPrice) > 0
      ? Math.round(Number(bestRow.lowPrice) * 100) / 100
      : null;
    return {
      productId: Number(product.productId ?? product.id),
      groupId: Number(groupId),
      groupName: String(group.name || ""),
      name: String(product.name || product.cleanName || ""),
      upc: productUpc(product),
      imageUrl: product.imageUrl || (product.productId ? `https://tcgplayer-cdn.tcgplayer.com/product/${product.productId}_in_1000x1000.jpg` : null),
      marketPriceCents: market != null ? toCents(market) : null,
      lowestListingCents: low != null ? toCents(low) : null,
      rawProduct: product,
    };
  };

  // 1. UPC lookup across all loaded groups: exact UPC match is CERTAIN.
  if (cleanDigits) {
    const upcHits = [];
    for (const group of groups) {
      const groupId = String(group.groupId ?? group.id);
      const products = productsByGroup[groupId] || [];
      for (const product of products) {
        if (!isSealedCatalogProduct(product)) continue;
        const pUpc = productUpc(product);
        if (pUpc && (pUpc === cleanDigits || pUpc.replace(/^0+/, "") === cleanDigits.replace(/^0+/, ""))) {
          upcHits.push(enrichProduct(group, product));
        }
      }
    }
    if (upcHits.length === 1) {
      return {
        status: "matched",
        confidence: "certain",
        matchType: "upc",
        selected: upcHits[0],
        choices: upcHits,
        setChoices: [],
        message: `Exact UPC barcode match (${cleanDigits}).`,
      };
    }
    if (upcHits.length > 1) {
      return {
        status: "needs_pick",
        confidence: "ambiguous",
        matchType: "upc",
        selected: null,
        choices: upcHits,
        setChoices: [],
        message: "More than one catalog product carries this UPC. Pick the exact one.",
      };
    }
    return {
      status: "no_match",
      confidence: "none",
      matchType: "upc",
      selected: null,
      choices: [],
      setChoices: [],
      message: `No sealed product in the catalog matched UPC ${cleanDigits}.`,
    };
  }

  // 2. Match set(s) by name. Handle sets that share names (e.g. Base Set vs Base Set 2, or duplicate names).
  const matchedGroups = setName ? groupsForSet(groups, setName) : [];
  // Also check if another set contains the exact query as a prefix/ambiguous sibling (e.g. "Base Set" when "Base Set (Shadowless)" also exists).
  const queryNorm = normalizeName(productQuery || productType || "");

  if (setName && !matchedGroups.length) {
    // Try substring matches on group names so we can offer real choices rather than failing silently.
    const setNorm = normalizeName(setName);
    const partialGroups = (groups || []).filter((g) => normalizeName(g.name).includes(setNorm));
    if (partialGroups.length > 1) {
      return {
        status: "needs_pick_set",
        confidence: "ambiguous",
        matchType: "set_name",
        selected: null,
        choices: [],
        setChoices: partialGroups.map((g) => ({ groupId: g.groupId ?? g.id, name: g.name })),
        message: `More than one set fits "${setName}". Pick the exact set.`,
      };
    }
    if (!partialGroups.length) {
      return {
        status: "no_match",
        confidence: "none",
        matchType: "set_name",
        selected: null,
        choices: [],
        setChoices: [],
        message: `No Pokémon set matched "${setName}" in TCGCSV.`,
      };
    }
    matchedGroups.push(partialGroups[0]);
  }

  if (matchedGroups.length > 1) {
    // Check if the products inside those groups still leave >1 choice (never silently pick between two sets!).
    return {
      status: "needs_pick_set",
      confidence: "ambiguous",
      matchType: "set_name",
      selected: null,
      choices: [],
      setChoices: matchedGroups.map((g) => ({ groupId: g.groupId ?? g.id, name: g.name })),
      message: `More than one set matches "${setName}". Pick the exact set.`,
    };
  }

  const targetGroups = matchedGroups.length ? matchedGroups : groups;
  const sealedProducts = [];
  for (const group of targetGroups) {
    const groupId = String(group.groupId ?? group.id);
    for (const product of (productsByGroup[groupId] || [])) {
      if (isSealedCatalogProduct(product)) sealedProducts.push(enrichProduct(group, product));
    }
  }

  if (!sealedProducts.length) {
    return {
      status: "no_match",
      confidence: "none",
      matchType: "name",
      selected: null,
      choices: [],
      setChoices: [],
      message: "No sealed products were found for this set in TCGCSV.",
    };
  }

  if (!queryNorm) {
    if (sealedProducts.length === 1) {
      return {
        status: "matched",
        confidence: "high",
        matchType: "name",
        selected: sealedProducts[0],
        choices: sealedProducts,
        setChoices: [],
        message: "Only one sealed product exists for this set.",
      };
    }
    return {
      status: "needs_pick",
      confidence: "ambiguous",
      matchType: "name",
      selected: null,
      choices: sealedProducts,
      setChoices: [],
      message: "Pick the exact sealed product from this set.",
    };
  }

  const NOISE_TOKENS = new Set(["pokemon", "tcg", "the", "with", "featuring", "includes", "promo", "card", "new", "sealed", "english"]);
  const rawTokens = queryNorm.split(" ").filter((t) => t.length >= 2 || /^\d+$/.test(t));
  const queryTokens = rawTokens.filter((t) => !NOISE_TOKENS.has(t));
  const effectiveTokens = queryTokens.length ? queryTokens : rawTokens;
  const exactNameHits = sealedProducts.filter((p) => normalizeName(p.name) === queryNorm);
  if (exactNameHits.length === 1) {
    return {
      status: "matched",
      confidence: "high",
      matchType: "name",
      selected: exactNameHits[0],
      choices: exactNameHits,
      setChoices: [],
      message: "Matched exact sealed product name.",
    };
  }

  const tokenHits = sealedProducts.filter((p) => {
    const hay = normalizeName(p.name);
    return effectiveTokens.every((t) => hay.includes(t));
  });

  if (tokenHits.length === 1) {
    return {
      status: "matched",
      confidence: "high",
      matchType: "name",
      selected: tokenHits[0],
      choices: tokenHits,
      setChoices: [],
      message: "Matched one sealed product in this set.",
    };
  }

  if (tokenHits.length > 1) {
    return {
      status: "needs_pick",
      confidence: "ambiguous",
      matchType: "name",
      selected: null,
      choices: tokenHits,
      setChoices: [],
      message: `${tokenHits.length} sealed products fit. Pick the exact one — never guessed.`,
    };
  }

  // Fallback: offer all sealed products in the matched set for manual pick.
  return {
    status: "needs_pick",
    confidence: "ambiguous",
    matchType: "name",
    selected: null,
    choices: sealedProducts,
    setChoices: [],
    message: "No single sealed product matched every word. Pick the right one from this set.",
  };
}

/**
 * Picks each card's best normal English version in a set, builds Top 3, Top 10, and Full Checklist.
 * Never fabricates PSA 9/10/population/sold prices: only attaches connected/typed data.
 */
function rankSetCards({
  products = [],
  prices = [],
  sourceUpdatedAt = null,
  gradedLookup = {}, // optional map by productId -> { psa9Cents, psa10Cents, population, source, updatedAt }
  sourceStatesNearMint = false,
} = {}) {
  const pricesByProduct = new Map();
  for (const row of prices) {
    const pid = String(row.productId);
    if (!pricesByProduct.has(pid)) pricesByProduct.set(pid, []);
    pricesByProduct.get(pid).push(row);
  }

  const cards = [];
  for (const product of products) {
    if (isSealedCatalogProduct(product) || isCodeCard(product)) continue;
    const number = productNumber(product);
    const rarity = extendedValue(product, ["Rarity"]);
    if (!number && !rarity) continue; // skip non-card accessories/merchandise

    const productName = String(product.name || product.cleanName || "").trim();
    const pid = String(product.productId ?? product.id);
    const rows = pricesByProduct.get(pid) || [];

    // Choose the card's best NORMAL English version (exclude 1st Edition / stamped / special variants when a plain finish exists).
    const normalRows = rows.filter((r) => !SPECIAL_VARIANT_PATTERN.test(String(r.subTypeName || "")));
    const candidateRows = normalRows.length ? normalRows : rows;

    const pricedRows = candidateRows
      .map((r) => ({ row: r, market: marketPrice(r) }))
      .filter((x) => x.market != null && x.market > 0)
      .sort((a, b) => b.market - a.market);

    const best = pricedRows[0] || null;
    const marketCents = best ? toCents(best.market) : null;
    const chosenVersion = best ? String(best.row.subTypeName || "Normal") : (candidateRows[0]?.subTypeName || "Not available");

    const gradedInfo = gradedLookup[pid] || null;

    cards.push({
      productId: Number(product.productId ?? product.id),
      name: productName,
      number: number || "—",
      normalizedNumber: normalizeNumber(number || ""),
      rarity: rarity || "Unknown",
      version: chosenVersion,
      imageUrl: product.imageUrl || (product.productId ? `https://tcgplayer-cdn.tcgplayer.com/product/${product.productId}_in_1000x1000.jpg` : null),
      marketPriceCents: marketCents,
      marketSource: marketCents != null ? "TCGplayer market price (TCGCSV)" : "Not available",
      conditionNote: sourceStatesNearMint
        ? "Near Mint (stated by source)"
        : "Source does not state condition (TCGplayer market price)",
      updatedAt: sourceUpdatedAt,
      psa9: gradedInfo?.psa9Cents != null
        ? { cents: gradedInfo.psa9Cents, source: gradedInfo.source, updatedAt: gradedInfo.updatedAt }
        : { cents: null, reason: "Not available (no connected PSA source or typed entry)" },
      psa10: gradedInfo?.psa10Cents != null
        ? { cents: gradedInfo.psa10Cents, source: gradedInfo.source, updatedAt: gradedInfo.updatedAt }
        : { cents: null, reason: "Not available (no connected PSA source or typed entry)" },
      population: gradedInfo?.population != null
        ? { count: gradedInfo.population, source: gradedInfo.source, updatedAt: gradedInfo.updatedAt }
        : { count: null, reason: "Not available (no connected PSA population source or typed entry)" },
      soldPrices: { status: "not_connected", label: "Sold prices: not connected" },
      chaseWarning: "Most packs do not have this card.",
    });
  }

  const sortedByValue = [...cards].sort((a, b) => {
    const av = a.marketPriceCents ?? -1;
    const bv = b.marketPriceCents ?? -1;
    if (bv !== av) return bv - av;
    return a.name.localeCompare(b.name);
  });

  const checklist = [...cards].sort((a, b) => {
    const an = parseInt(a.normalizedNumber.split("/")[0], 10);
    const bn = parseInt(b.normalizedNumber.split("/")[0], 10);
    if (Number.isFinite(an) && Number.isFinite(bn) && an !== bn) return an - bn;
    return a.name.localeCompare(b.name);
  });

  return {
    totalCards: cards.length,
    pricedCards: cards.filter((c) => c.marketPriceCents != null).length,
    top3: sortedByValue.slice(0, 3),
    top10: sortedByValue.slice(0, 10),
    checklist,
  };
}

/**
 * Computes shelf cost, cost per pack, over/under sealed market, and comparison against
 * single pack, booster bundle, and booster box from the same set.
 */
function analyzeShelfPrice({
  shelfPriceCents,
  taxRatePct = 0,
  packCount,
  sealedMarketPriceCents = null,
  comparableSealed = [], // [{ productType, name, packCount, marketPriceCents }]
} = {}) {
  if (shelfPriceCents == null || !Number.isFinite(Number(shelfPriceCents)) || Number(shelfPriceCents) < 0) {
    return null;
  }
  const shelf = Math.round(Number(shelfPriceCents));
  const taxPct = Number.isFinite(Number(taxRatePct)) && Number(taxRatePct) >= 0 ? Number(taxRatePct) : 0;
  const taxCents = Math.round((shelf * taxPct) / 100);
  const totalPaidCents = shelf + taxCents;
  const validPacks = Number.isInteger(Number(packCount)) && Number(packCount) > 0 ? Number(packCount) : null;
  const costPerPackCents = validPacks ? Math.round(totalPaidCents / validPacks) : null;

  let overUnderMarketCents = null;
  let overUnderMarketPct = null;
  if (sealedMarketPriceCents != null && sealedMarketPriceCents > 0) {
    overUnderMarketCents = totalPaidCents - sealedMarketPriceCents;
    overUnderMarketPct = Math.round((overUnderMarketCents / sealedMarketPriceCents) * 1000) / 10;
  }

  const comparisons = (comparableSealed || [])
    .filter((c) => c && c.marketPriceCents > 0 && c.packCount > 0)
    .map((c) => {
      const theirPerPackCents = Math.round(c.marketPriceCents / c.packCount);
      const samePacksCostCents = validPacks ? Math.round((c.marketPriceCents * validPacks) / c.packCount) : null;
      return {
        productType: c.productType,
        name: c.name,
        packCount: c.packCount,
        marketPriceCents: c.marketPriceCents,
        costPerPackCents: theirPerPackCents,
        samePacksCostCents,
      };
    });

  return {
    shelfPriceCents: shelf,
    taxRatePct: taxPct,
    taxCents,
    totalPaidCents,
    packCount: validPacks,
    costPerPackCents,
    sealedMarketPriceCents,
    overUnderMarketCents,
    overUnderMarketPct,
    comparisons,
  };
}

/** Deterministic PRNG (Mulberry32) so simulations are 100% reproducible for tests and UI. */
function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Net sale proceeds for one pulled single card after selling fee, shipping, and bulk floor. */
function singleCardNetCents(marketCents, { sellingFeePct = 0, singleShippingCents = 0, minSingleSaleCents = 0, bulkCardCents = 0 } = {}) {
  if (marketCents == null || marketCents <= 0) return Math.max(0, Math.floor(bulkCardCents || 0));
  if (marketCents < (minSingleSaleCents || 0)) return Math.max(0, Math.floor(bulkCardCents || 0));
  const fee = percentCeilCents(marketCents, sellingFeePct || 0);
  const net = marketCents - fee - Math.round(singleShippingCents || 0);
  return Math.max(Math.max(0, Math.floor(bulkCardCents || 0)), net);
}

function normalizeRarityKey(rarity) {
  return normalizeName(String(rarity || ""));
}

/**
 * Analytical expected value + pull chances + seeded Monte Carlo simulation for ripping `packCount` packs.
 * Requires a real sourced pull rate. Returns `{ available: false }` when pull rate is missing.
 */
function calculateRipAnalysis({
  pullRate = null,
  cards = [],
  packCount,
  totalPaidCents,
  sellingFeePct = 0,
  singleShippingCents = 0,
  minSingleSaleCents = 0,
  bulkCardCents = 0,
  knownPromoTotalCents = 0,
  chaseThresholdCents = null,
  trials = 4000,
  seed = 20261216,
} = {}) {
  if (!pullRate || !Array.isArray(pullRate.slots) || !pullRate.slots.length) {
    return {
      available: false,
      reason: "Pull rates are missing for this set. No pull chance or expected value is shown until you add a sourced pull rate.",
      expectedValuePerPackCents: null,
      expectedValueProductCents: null,
    };
  }
  if (!Number.isInteger(Number(packCount)) || Number(packCount) <= 0) {
    return {
      available: false,
      reason: "Pack count is missing. Enter how many packs are in this product first.",
      expectedValuePerPackCents: null,
      expectedValueProductCents: null,
    };
  }

  const N = Number(packCount);
  const netOpts = { sellingFeePct, singleShippingCents, minSingleSaleCents, bulkCardCents };

  // Bucket real cards by normalized rarity (only cards with a real price enter the average for that rarity;
  // missing-price cards are tracked honestly).
  const buckets = new Map();
  for (const card of cards) {
    const key = normalizeRarityKey(card.rarity);
    if (!key) continue;
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(card);
  }

  const rarityBreakdown = [];
  let evPerPackMid = 0;
  let evPerPackLow = 0;
  let evPerPackHigh = 0;
  let probNoChasePerPack = 1;
  const chaseFloor = chaseThresholdCents != null ? chaseThresholdCents : totalPaidCents;

  const slotPlans = [];
  for (const slot of pullRate.slots) {
    const slotEntries = [];
    let slotChaseProb = 0;
    for (const r of slot.rarities) {
      const key = normalizeRarityKey(r.rarity);
      const matchingCards = buckets.get(key) || [];
      const pricedCards = matchingCards.filter((c) => c.marketPriceCents != null && c.marketPriceCents > 0);
      const netValues = pricedCards.map((c) => singleCardNetCents(c.marketPriceCents, netOpts));
      const avgGrossCents = pricedCards.length
        ? Math.round(pricedCards.reduce((s, c) => s + c.marketPriceCents, 0) / pricedCards.length)
        : 0;
      const avgNetCents = netValues.length
        ? Math.round(netValues.reduce((s, v) => s + v, 0) / netValues.length)
        : 0;

      const pMid = Math.max(0, Math.min(1, r.ratePct / 100));
      const margin = Math.max(0, (r.marginPct || 0) / 100);
      const pLow = Math.max(0, pMid - margin);
      const pHigh = Math.min(1, pMid + margin);

      const evPackMid = pMid * avgNetCents;
      const evPackLow = pLow * avgNetCents;
      const evPackHigh = pHigh * avgNetCents;

      evPerPackMid += evPackMid;
      evPerPackLow += evPackLow;
      evPerPackHigh += evPackHigh;

      const chanceAtLeastOneInProduct = 1 - Math.pow(1 - pMid, N);
      const chaseCountInBucket = chaseFloor > 0
        ? pricedCards.filter((c) => c.marketPriceCents >= chaseFloor).length
        : 0;
      if (pricedCards.length > 0 && chaseCountInBucket > 0) {
        slotChaseProb += pMid * (chaseCountInBucket / pricedCards.length);
      }

      rarityBreakdown.push({
        slotId: slot.slotId,
        slotLabel: slot.slotLabel,
        rarity: r.rarity,
        ratePct: r.ratePct,
        marginPct: r.marginPct || 0,
        rateRangePct: [Math.round(pLow * 10000) / 100, Math.round(pHigh * 10000) / 100],
        cardsInSet: matchingCards.length,
        pricedCardsInSet: pricedCards.length,
        avgGrossCents,
        avgNetCents,
        evPerPackCents: Math.round(evPackMid),
        evPerProductCents: Math.round(evPackMid * N),
        chanceInProductPct: Math.round(chanceAtLeastOneInProduct * 1000) / 10,
      });

      slotEntries.push({
        rarity: r.rarity,
        pMid,
        grossValues: pricedCards.map((c) => c.marketPriceCents),
        netValues,
      });
    }
    probNoChasePerPack *= (1 - Math.min(1, slotChaseProb));
    slotPlans.push({ slotId: slot.slotId, entries: slotEntries });
  }

  const evPerPackCents = Math.round(evPerPackMid);
  const evProductPacksCents = Math.round(evPerPackMid * N);
  const evProductLowCents = Math.round(evPerPackLow * N) + knownPromoTotalCents;
  const evProductMidCents = evProductPacksCents + knownPromoTotalCents;
  const evProductHighCents = Math.round(evPerPackHigh * N) + knownPromoTotalCents;
  const chanceAtLeastOneChasePct = Math.round((1 - Math.pow(probNoChasePerPack, N)) * 1000) / 10;

  // Seeded Monte Carlo simulation across `trials` runs of `N` packs.
  const rand = mulberry32(seed);
  const results = new Array(trials);
  let hitCardOverPaid = 0;
  let lessThanHalfBack = 0;
  let cameOutAhead = 0;

  // Bulk cards per pack outside hits (valued conservatively at 0 unless caller adds bulk value per pack;
  // cards pulled from tracked rarities below minSingleSaleCents already get bulkCardCents).
  for (let t = 0; t < trials; t++) {
    let totalNet = knownPromoTotalCents;
    let pulledOverPaid = false;

    for (let p = 0; p < N; p++) {
      for (const slot of slotPlans) {
        const roll = rand();
        let cum = 0;
        for (const entry of slot.entries) {
          cum += entry.pMid;
          if (roll < cum) {
            if (entry.netValues.length > 0) {
              const idx = Math.floor(rand() * entry.netValues.length);
              totalNet += entry.netValues[idx];
              if (totalPaidCents > 0 && entry.grossValues[idx] >= totalPaidCents) {
                pulledOverPaid = true;
              }
            }
            break;
          }
        }
      }
    }

    results[t] = totalNet;
    if (pulledOverPaid) hitCardOverPaid++;
    if (totalPaidCents > 0 && totalNet < totalPaidCents * 0.5) lessThanHalfBack++;
    if (totalPaidCents > 0 && totalNet > totalPaidCents) cameOutAhead++;
  }

  results.sort((a, b) => a - b);
  const pct = (q) => results[Math.min(results.length - 1, Math.max(0, Math.floor(results.length * q)))];
  const simMean = Math.round(results.reduce((s, v) => s + v, 0) / trials);

  // Most common result (rounded to $5 bucket for plain wording, alongside exact median).
  const bucketCounts = new Map();
  for (const val of results) {
    const b = Math.floor(val / 500) * 500;
    bucketCounts.set(b, (bucketCounts.get(b) || 0) + 1);
  }
  let modalBucket = 0;
  let modalCount = -1;
  for (const [b, count] of bucketCounts.entries()) {
    if (count > modalCount) { modalCount = count; modalBucket = b; }
  }

  return {
    available: true,
    pullRateMeta: {
      sourceName: pullRate.sourceName,
      sourceAuthor: pullRate.sourceAuthor || null,
      sourceUrl: pullRate.sourceUrl,
      packsCounted: pullRate.packsCounted,
      packsCountedNote: pullRate.packsCountedNote || `${pullRate.packsCounted} packs counted`,
      updatedDate: pullRate.updatedDate,
      testedType: "community_tested",
      disclaimer: "Community-tested pull rates (not official). True rates can fall anywhere in the shown 95% range.",
    },
    packCount: N,
    expectedValuePerPackCents: evPerPackCents,
    expectedValueProductCents: evProductMidCents,
    expectedValueRangeCents: {
      low: evProductLowCents,
      mid: evProductMidCents,
      high: evProductHighCents,
    },
    promoAddedCents: knownPromoTotalCents,
    chanceAtLeastOneChasePct,
    chaseReminder: "Most packs do not have a chase card.",
    rarityBreakdown,
    simulation: {
      seed,
      trials,
      averageResultCents: simMean,
      mostCommonBucketCents: [modalBucket, modalBucket + 500],
      lowResultCents: pct(0.10),
      middleResultCents: pct(0.50),
      highResultCents: pct(0.90),
      chancePullOverPaidPct: Math.round((hitCardOverPaid / trials) * 1000) / 10,
      chanceLessThanHalfBackPct: Math.round((lessThanHalfBack / trials) * 1000) / 10,
      chanceComeOutAheadPct: Math.round((cameOutAhead / trials) * 1000) / 10,
    },
    whatEvLeavesOut: [
      "Time spent opening, sleeving, photographing, listing, and packing orders.",
      "Cards that sit unsold or drop in price before they sell.",
      "Factory print lines, whitening, or off-center cards straight out of a pack.",
      "Grading fees and turnaround risk if you plan to grade hits.",
      "Income taxes and payment/dispute losses.",
    ],
  };
}

/**
 * RIP OR RESELL — Top-of-page decision comparing:
 * 1. RESELL SEALED (after fee + shipping/supplies, at market AND lowest listing, plus max store price)
 * 2. RIP IT (when sourced pull rate exists; honest missing notice when absent)
 * 3. KEEP SEALED (real observed price history only, no future promise)
 *
 * Verdict rules:
 * - "RIP": ONLY when pull rate exists AND rip average after costs > totalPaidCents AND rip average > resellNetAtMarketCents.
 * - "RESELL": When resell net profit (at market) > 0 AND >= targetProfitCents (and not beaten by RIP).
 * - "RIP FOR FUN ONLY": Neither profitable to resell nor to rip, pull rate exists, and shelf price is not severely overpriced (<= 115% of sealed market, or sealed market unknown).
 * - "PASS": Otherwise (overpriced shelf price, unprofitable resell, and either no pull rates or heavily negative rip).
 */
function evaluateRipOrResell({
  shelfPriceCents,
  taxRatePct = 0,
  packCount,
  sealedMarketPriceCents = null,
  sealedLowestListingCents = null,
  sellingFeePct = 0,
  sealedShippingAndSuppliesCents = 0,
  singleShippingCents = 0,
  targetProfitCents = 0,
  minSingleSaleCents = 0,
  bulkCardCents = 0,
  knownPromoTotalCents = 0,
  pullRate = null,
  cards = [],
  sealedHistory = [],
  trials = 4000,
  seed = 20261216,
} = {}) {
  const shelf = Math.round(Number(shelfPriceCents || 0));
  const taxPct = Number.isFinite(Number(taxRatePct)) && Number(taxRatePct) >= 0 ? Number(taxRatePct) : 0;
  const taxCents = Math.round((shelf * taxPct) / 100);
  const totalPaidCents = shelf + taxCents;

  // 1. RESELL SEALED
  const calcResellNet = (saleCents) => {
    if (saleCents == null || saleCents <= 0) return null;
    const fee = percentCeilCents(saleCents, sellingFeePct || 0);
    return saleCents - fee - Math.round(sealedShippingAndSuppliesCents || 0);
  };
  const resellNetAtMarketCents = calcResellNet(sealedMarketPriceCents);
  const resellProfitAtMarketCents = resellNetAtMarketCents != null ? resellNetAtMarketCents - totalPaidCents : null;
  const resellNetAtLowestCents = calcResellNet(sealedLowestListingCents);
  const resellProfitAtLowestCents = resellNetAtLowestCents != null ? resellNetAtLowestCents - totalPaidCents : null;

  // Highest store shelf price (before tax) that still leaves `targetProfitCents` at sealed market price.
  let maxStorePriceCents = null;
  if (resellNetAtMarketCents != null) {
    const maxTotalWithTax = resellNetAtMarketCents - Math.round(targetProfitCents || 0);
    maxStorePriceCents = maxTotalWithTax > 0 ? floorCents(maxTotalWithTax / (1 + taxPct / 100)) : 0;
  }

  const resell = {
    available: resellNetAtMarketCents != null || resellNetAtLowestCents != null,
    sealedMarketPriceCents,
    sealedLowestListingCents,
    sellingFeePct,
    shippingAndSuppliesCents: Math.round(sealedShippingAndSuppliesCents || 0),
    netAtMarketCents: resellNetAtMarketCents,
    profitAtMarketCents: resellProfitAtMarketCents,
    netAtLowestCents: resellNetAtLowestCents,
    profitAtLowestCents: resellProfitAtLowestCents,
    maxStorePriceCents,
  };

  // 2. RIP IT
  const rip = calculateRipAnalysis({
    pullRate,
    cards,
    packCount,
    totalPaidCents,
    sellingFeePct,
    singleShippingCents,
    minSingleSaleCents,
    bulkCardCents,
    knownPromoTotalCents,
    trials,
    seed,
  });

  // 3. KEEP SEALED (real history only)
  const validHistory = (Array.isArray(sealedHistory) ? sealedHistory : [])
    .filter((row) => row && row.observed_date && row.market_cents != null)
    .sort((a, b) => String(a.observed_date).localeCompare(String(b.observed_date)));

  let historyChangeCents = null;
  if (validHistory.length >= 2) {
    historyChangeCents = validHistory[validHistory.length - 1].market_cents - validHistory[0].market_cents;
  }
  const keepSealed = {
    points: validHistory,
    hasHistory: validHistory.length > 0,
    firstDate: validHistory[0]?.observed_date || null,
    latestDate: validHistory[validHistory.length - 1]?.observed_date || null,
    changeCents: historyChangeCents,
    note: validHistory.length
      ? "Real recorded market snapshots only — past prices are not a promise about the future."
      : "No saved price history for this sealed product yet. Past prices are never a promise about the future.",
  };

  // VERDICT
  const minProfit = Math.max(0, Math.round(targetProfitCents || 0));
  const ripEv = rip.available ? rip.expectedValueProductCents : null;
  const ripBeatsCost = ripEv != null && totalPaidCents > 0 && ripEv > totalPaidCents;
  const ripBeatsResell = ripEv != null && (resellNetAtMarketCents == null || ripEv > resellNetAtMarketCents);
  const resellProfitable = resellProfitAtMarketCents != null && resellProfitAtMarketCents > 0 && resellProfitAtMarketCents >= minProfit;

  let verdict;
  let reason;

  if (rip.available && ripBeatsCost && ripBeatsResell) {
    verdict = "RIP";
    reason = `Average rip return after selling costs ($${(ripEv / 100).toFixed(2)}) beats both what you pay ($${(totalPaidCents / 100).toFixed(2)}) and reselling sealed${resellNetAtMarketCents != null ? ` ($${(resellNetAtMarketCents / 100).toFixed(2)})` : ""}.`;
  } else if (resellProfitable) {
    verdict = "RESELL";
    reason = `Reselling sealed at market leaves $${(resellProfitAtMarketCents / 100).toFixed(2)} profit after fees and shipping${!rip.available ? " (rip odds are not known yet)" : " and beats ripping"}.`;
  } else if (rip.available && (sealedMarketPriceCents == null || totalPaidCents <= Math.round(sealedMarketPriceCents * 1.12)) && ripEv >= Math.round(totalPaidCents * 0.45)) {
    verdict = "RIP FOR FUN ONLY";
    reason = `Expected rip return ($${(ripEv / 100).toFixed(2)}) is below your $${(totalPaidCents / 100).toFixed(2)} cost and reselling does not meet your profit target — only buy to enjoy opening packs.`;
  } else {
    verdict = "PASS";
    if (!rip.available && resellProfitAtMarketCents != null) {
      reason = `Reselling sealed leaves $${(resellProfitAtMarketCents / 100).toFixed(2)} (below target) and rip odds are not known for this set.`;
    } else if (sealedMarketPriceCents != null && totalPaidCents > sealedMarketPriceCents) {
      reason = `Store total ($${(totalPaidCents / 100).toFixed(2)}) is over sealed market ($${(sealedMarketPriceCents / 100).toFixed(2)}) and ripping loses money on average.`;
    } else {
      reason = "Neither reselling sealed nor ripping clears your costs and profit target.";
    }
  }

  return {
    verdict,
    reason,
    shelfPriceCents: shelf,
    taxRatePct: taxPct,
    taxCents,
    totalPaidCents,
    resell,
    rip,
    keepSealed,
  };
}

/**
 * Part A (5): Grading check for one card.
 * Missing ANY required input returns `status: "incomplete"` with NO answer (never guesses).
 */
function evaluateGradingCheck({
  rawPriceCents = null,
  psa9PriceCents = null,
  psa10PriceCents = null,
  gradingFeeCents = null,
  shippingToGraderCents = null,
  shippingFromGraderCents = null,
  sellingFeePct = null,
  sellingShippingCents = 0,
  feesDate = null,
  prob10Pct = null,
  prob9Pct = null,
  gradeChanceSource = null, // "typed" | "population"
  populationMeta = null, // { psa10Count, psa9Count, totalGraded, source, date }
} = {}) {
  const missing = [];
  if (rawPriceCents == null || rawPriceCents <= 0) missing.push("Raw price");
  if (psa9PriceCents == null || psa9PriceCents <= 0) missing.push("PSA 9 price");
  if (psa10PriceCents == null || psa10PriceCents <= 0) missing.push("PSA 10 price");
  if (gradingFeeCents == null || gradingFeeCents < 0) missing.push("Grading fee");
  if (shippingToGraderCents == null || shippingToGraderCents < 0) missing.push("Shipping to grader");
  if (shippingFromGraderCents == null || shippingFromGraderCents < 0) missing.push("Return shipping from grader");
  if (sellingFeePct == null || !Number.isFinite(Number(sellingFeePct)) || Number(sellingFeePct) < 0) missing.push("Selling fee %");
  if (!feesDate || !String(feesDate).trim()) missing.push("Fee date");

  if (missing.length) {
    return {
      status: "incomplete",
      answer: null,
      missing,
      message: `Cannot calculate grading check yet. Missing: ${missing.join(", ")}.`,
    };
  }

  const sellShip = Math.max(0, Math.round(Number(sellingShippingCents || 0)));
  const gradingCosts = Math.round(gradingFeeCents) + Math.round(shippingToGraderCents) + Math.round(shippingFromGraderCents);
  const netAfterSell = (price) => Math.round(price) - percentCeilCents(price, sellingFeePct) - sellShip;

  const netRawCents = netAfterSell(rawPriceCents);
  const netPsa9Cents = netAfterSell(psa9PriceCents) - gradingCosts;
  const netPsa10Cents = netAfterSell(psa10PriceCents) - gradingCosts;

  // Break-even chance p of a PSA 10 (assuming non-10 outcomes get PSA 9):
  // p * netPsa10 + (1 - p) * netPsa9 = netRaw  =>  p = (netRaw - netPsa9) / (netPsa10 - netPsa9)
  let breakEvenProb10Pct = null;
  let breakEvenNote = "";
  const spread = netPsa10Cents - netPsa9Cents;
  if (netPsa9Cents >= netRawCents) {
    breakEvenProb10Pct = 0;
    breakEvenNote = "Even a PSA 9 leaves as much or more than selling raw now.";
  } else if (netPsa10Cents <= netRawCents || spread <= 0) {
    breakEvenProb10Pct = null;
    breakEvenNote = "Even a 100% chance of PSA 10 does not beat selling raw after grading and selling costs.";
  } else {
    breakEvenProb10Pct = Math.round(((netRawCents - netPsa9Cents) / spread) * 1000) / 10;
    breakEvenNote = `You need at least a ${breakEvenProb10Pct}% chance of a PSA 10 (assuming a 9 otherwise) to beat selling raw.`;
  }

  // Optional expected value if grade chances were typed or derived from population.
  let p10 = prob10Pct != null && Number.isFinite(Number(prob10Pct)) ? Number(prob10Pct) : null;
  let p9 = prob9Pct != null && Number.isFinite(Number(prob9Pct)) ? Number(prob9Pct) : null;
  let usedSource = gradeChanceSource;
  if (p10 == null && populationMeta && Number(populationMeta.totalGraded) > 0 && Number.isFinite(Number(populationMeta.psa10Count))) {
    p10 = Math.round((Number(populationMeta.psa10Count) / Number(populationMeta.totalGraded)) * 1000) / 10;
    if (Number.isFinite(Number(populationMeta.psa9Count))) {
      p9 = Math.round((Number(populationMeta.psa9Count) / Number(populationMeta.totalGraded)) * 1000) / 10;
    }
    usedSource = "population";
  }

  let expectedGradedNetCents = null;
  let expectedGainOverRawCents = null;
  let populationWarning = null;
  if (p10 != null && p10 >= 0 && p10 <= 100) {
    const effP9 = p9 != null && p9 >= 0 && p10 + p9 <= 100 ? p9 : (100 - p10);
    const effLower = Math.max(0, 100 - p10 - effP9);
    // Lower grades conservatively valued at netRaw - gradingCosts (worst case: paid grading fees for raw value).
    const netLowerCents = netRawCents - gradingCosts;
    expectedGradedNetCents = Math.round((p10 / 100) * netPsa10Cents + (effP9 / 100) * netPsa9Cents + (effLower / 100) * netLowerCents);
    expectedGainOverRawCents = expectedGradedNetCents - netRawCents;
    if (usedSource === "population") {
      populationWarning = "PSA population reflects past graded copies, NOT your specific card's chance of getting a 10.";
    }
  }

  return {
    status: "complete",
    answer: expectedGainOverRawCents != null
      ? (expectedGainOverRawCents > 0 ? "worth_considering" : "sell_raw")
      : (breakEvenProb10Pct === null ? "sell_raw" : "needs_your_grade_chance"),
    feesDate,
    gradingCostsCents: gradingCosts,
    netRawCents,
    netPsa9Cents,
    netPsa10Cents,
    breakEvenProb10Pct,
    breakEvenNote,
    prob10Pct: p10,
    prob9Pct: p9,
    gradeChanceSource: usedSource || null,
    populationWarning,
    expectedGradedNetCents,
    expectedGainOverRawCents,
  };
}

module.exports = {
  REVIEWED_PACK_TABLE,
  productUpc,
  isSealedCatalogProduct,
  parseSealedProductDetails,
  matchSealedProduct,
  rankSetCards,
  analyzeShelfPrice,
  singleCardNetCents,
  calculateRipAnalysis,
  evaluateRipOrResell,
  evaluateGradingCheck,
};

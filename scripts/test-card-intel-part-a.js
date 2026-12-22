"use strict";

// Tests for Part A: Set Intelligence & Rip-or-Resell.
// Uses realistic TCGCSV ME04: Chaos Rising & Perfect Order shapes (no network calls).
// Pull-rate checks read a temporary file, never the owner's data/pull-rates.json.

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const assert = require("node:assert/strict");

const {
  matchSealedProduct,
  parseSealedProductDetails,
  rankSetCards,
  analyzeShelfPrice,
  calculateRipAnalysis,
  evaluateRipOrResell,
  evaluateGradingCheck,
} = require("../lib/cardIntel/setIntel");
const { loadBundledPullRates, findPullRateForSet, validatePullRateEntry } = require("../lib/cardIntel/pullRates");
const { readSealedProductPhoto } = require("../lib/cardIntel/sealedReader");

// Realistic TCGCSV category 3 fixtures (shaped like group 24655 "ME04: Chaos Rising" & "ME03: Perfect Order")
const GROUPS = [
  { groupId: 24655, name: "ME04: Chaos Rising" },
  { groupId: 24500, name: "ME03: Perfect Order" },
  { groupId: 1001, name: "Base Set" },
  { groupId: 1002, name: "Base Set (Shadowless)" },
  { groupId: 1003, name: "Base Set 2" },
];

const PRODUCTS_BY_GROUP = {
  "24655": [
    {
      productId: 900001,
      name: "ME04: Chaos Rising Booster Box",
      extendedData: [{ name: "UPC", value: "0820650859991" }],
    },
    {
      productId: 900002,
      name: "ME04: Chaos Rising Booster Bundle",
      extendedData: [{ name: "UPC", value: "0820650859992" }],
    },
    {
      productId: 900003,
      name: "ME04: Chaos Rising Sleeved Booster Pack",
      extendedData: [{ name: "UPC", value: "0820650859993" }],
    },
    {
      productId: 900004,
      name: "ME04: Chaos Rising 3-Pack Blister [Chikorita]",
      extendedData: [{ name: "UPC", value: "0820650859994" }],
    },
    {
      productId: 900005,
      name: "ME04: Chaos Rising 3-Pack Blister [Cyndaquil]",
      extendedData: [{ name: "UPC", value: "0820650859995" }],
    },
    {
      productId: 900006,
      name: "ME04: Chaos Rising Code Card - Booster Pack",
      extendedData: [],
    },
    // Real cards with Number & Rarity
    {
      productId: 910001,
      name: "Mega Rayquaza ex",
      extendedData: [{ name: "Number", value: "122/122" }, { name: "Rarity", value: "Mega Hyper Rare" }],
    },
    {
      productId: 910002,
      name: "Umbreon ex",
      extendedData: [{ name: "Number", value: "118/122" }, { name: "Rarity", value: "Special Illustration Rare" }],
    },
    {
      productId: 910003,
      name: "Gengar",
      extendedData: [{ name: "Number", value: "105/122" }, { name: "Rarity", value: "Illustration Rare" }],
    },
    {
      productId: 910004,
      name: "Pikachu ex",
      extendedData: [{ name: "Number", value: "042/122" }, { name: "Rarity", value: "Double Rare" }],
    },
    {
      productId: 910005,
      name: "Mystery Promo Missing Price",
      extendedData: [{ name: "Number", value: "099/122" }, { name: "Rarity", value: "Ultra Rare" }],
    },
  ],
  "24500": [
    {
      productId: 800001,
      name: "ME03: Perfect Order 3-Pack Blister [Chikorita]",
      extendedData: [{ name: "UPC", value: "0196214111111" }],
    },
  ],
};

const PRICES_BY_GROUP = {
  "24655": [
    { productId: 900001, subTypeName: "Normal", marketPrice: 180.0, lowPrice: 172.0 },
    { productId: 900002, subTypeName: "Normal", marketPrice: 36.0, lowPrice: 33.0 },
    { productId: 900003, subTypeName: "Normal", marketPrice: 5.5, lowPrice: 5.0 },
    { productId: 900004, subTypeName: "Normal", marketPrice: 18.0, lowPrice: 16.5 },
    { productId: 900005, subTypeName: "Normal", marketPrice: 17.5, lowPrice: 16.0 },
    // Cards (including a Stamped variant that must NOT beat normal English finish for Top 3)
    { productId: 910001, subTypeName: "Holofoil", marketPrice: 240.0 },
    { productId: 910001, subTypeName: "Staff Prerelease Stamped", marketPrice: 900.0 },
    { productId: 910002, subTypeName: "Holofoil", marketPrice: 120.0 },
    { productId: 910003, subTypeName: "Holofoil", marketPrice: 30.0 },
    { productId: 910004, subTypeName: "Holofoil", marketPrice: 4.0 },
    { productId: 910005, subTypeName: "Holofoil", marketPrice: 0 }, // zero price -> missing
  ],
  "24500": [
    { productId: 800001, subTypeName: "Normal", marketPrice: 19.0, lowPrice: 17.0 },
  ],
};

test("set found by exact UPC is certain; by name finds exact single product", () => {
  const byUpc = matchSealedProduct({
    upc: "0820650859992",
    groups: GROUPS,
    productsByGroup: PRODUCTS_BY_GROUP,
    pricesByGroup: PRICES_BY_GROUP,
  });
  assert.equal(byUpc.status, "matched");
  assert.equal(byUpc.confidence, "certain");
  assert.equal(byUpc.matchType, "upc");
  assert.equal(byUpc.selected.productId, 900002);

  const byName = matchSealedProduct({
    setName: "Chaos Rising",
    productQuery: "Booster Box",
    groups: GROUPS,
    productsByGroup: PRODUCTS_BY_GROUP,
    pricesByGroup: PRICES_BY_GROUP,
  });
  assert.equal(byName.status, "matched");
  assert.equal(byName.selected.productId, 900001);
});

test("two sealed products that fit asks owner to pick; never guesses", () => {
  const res = matchSealedProduct({
    setName: "Chaos Rising",
    productQuery: "3-Pack Blister",
    groups: GROUPS,
    productsByGroup: PRODUCTS_BY_GROUP,
    pricesByGroup: PRICES_BY_GROUP,
  });
  assert.equal(res.status, "needs_pick");
  assert.equal(res.selected, null);
  assert.equal(res.choices.length, 2);
});

test("set with the same name as another asks owner to pick the exact set", () => {
  const res = matchSealedProduct({
    setName: "Base Set",
    productQuery: "Booster Box",
    groups: GROUPS,
    productsByGroup: PRODUCTS_BY_GROUP,
    pricesByGroup: PRICES_BY_GROUP,
  });
  assert.equal(res.status, "needs_pick_set");
  assert.equal(res.selected, null);
  assert.ok(res.setChoices.length >= 2);
});

test("promo cards are kept apart from pack pulls, and promo value is added only if exact price is known", () => {
  const withoutPrice = parseSealedProductDetails(PRODUCTS_BY_GROUP["24655"][3]);
  assert.equal(withoutPrice.packCount, 3);
  assert.equal(withoutPrice.promoCards.length, 1);
  assert.equal(withoutPrice.promoCards[0].name, "Chikorita");
  assert.equal(withoutPrice.promoCards[0].countedAsPackPull, false);
  assert.equal(withoutPrice.promoCards[0].addedToValue, false);
  assert.equal(withoutPrice.knownPromoTotalCents, 0);

  const withExactPrice = parseSealedProductDetails(PRODUCTS_BY_GROUP["24655"][3], {
    promoPriceMap: { chikorita: 275 },
  });
  assert.equal(withExactPrice.promoCards[0].addedToValue, true);
  assert.equal(withExactPrice.knownPromoTotalCents, 275);

  const multiSet = parseSealedProductDetails({ name: "Paldea Friends Mini Tin" });
  assert.equal(multiSet.isMultiSet, true);
  assert.equal(multiSet.packCount, 2);
});

test("top three picks best normal English version, excludes code cards, shows condition & chase warning, leaves zero/missing price empty", () => {
  const ranked = rankSetCards({
    products: PRODUCTS_BY_GROUP["24655"],
    prices: PRICES_BY_GROUP["24655"],
    sourceUpdatedAt: "2026-12-16T06:00:00Z",
    sourceStatesNearMint: false,
  });
  assert.equal(ranked.totalCards, 5, "sealed products and code cards are excluded");
  assert.equal(ranked.top3.length, 3);
  assert.equal(ranked.top3[0].name, "Mega Rayquaza ex");
  assert.equal(ranked.top3[0].marketPriceCents, 24000, "picks normal Holofoil ($240), not Staff Stamped ($900)");
  assert.equal(ranked.top3[0].version, "Holofoil");
  assert.match(ranked.top3[0].conditionNote, /does not state condition/i);
  assert.match(ranked.top3[0].chaseWarning, /Most packs do not have/i);
  assert.equal(ranked.top3[0].soldPrices.label, "Sold prices: not connected");
  assert.equal(ranked.top3[0].psa9.cents, null);
  assert.equal(ranked.top3[0].psa10.cents, null);

  const zeroCard = ranked.checklist.find((c) => c.productId === 910005);
  assert.equal(zeroCard.marketPriceCents, null, "zero price must be treated as missing");
});

test("cost per pack and comparison against single pack, bundle, and booster box", () => {
  const analysis = analyzeShelfPrice({
    shelfPriceCents: 1499,
    taxRatePct: 0,
    packCount: 3,
    sealedMarketPriceCents: 1800,
    comparableSealed: [
      { productType: "Single Booster Pack", name: "Sleeved Pack", packCount: 1, marketPriceCents: 550 },
      { productType: "Booster Bundle", name: "Booster Bundle", packCount: 6, marketPriceCents: 3600 },
      { productType: "Booster Box", name: "Booster Box", packCount: 36, marketPriceCents: 18000 },
    ],
  });
  assert.equal(analysis.costPerPackCents, 500); // 1499 / 3 = 499.67 -> 500c
  assert.equal(analysis.overUnderMarketCents, -301);
  assert.equal(analysis.comparisons.length, 3);
  assert.equal(analysis.comparisons[2].costPerPackCents, 500); // $180 / 36 = $5.00
  assert.equal(analysis.comparisons[2].samePacksCostCents, 1500); // 3 packs at box rate = $15.00
});

test("expected value matches hand-worked example and multi-pack chance 1-(1-p)^N is exact", () => {
  // Hand-worked example:
  // 1 rarity in 1 slot: Special Illustration Rare at 10% per pack, 1 card worth $100.00 (10000c)
  // Selling fee = 10% ($10.00), single shipping = $2.00 -> Net per hit = $88.00 (8800c)
  // EV per pack = 0.10 * 8800 = 880c ($8.80)
  // For 3 packs: EV = 3 * 880 = 2640c ($26.40)
  // Chance of >= 1 hit in 3 packs = 1 - (0.9)^3 = 1 - 0.729 = 27.1%
  const pullRate = validatePullRateEntry({
    setName: "Hand Worked Set",
    sourceName: "Test Study",
    sourceUrl: "https://example.com/pulls",
    packsCounted: 1000,
    updatedDate: "2026-12-16",
    slots: [
      {
        slotId: "rare_slot",
        slotLabel: "Rare slot",
        rarities: [{ rarity: "Special Illustration Rare", ratePct: 10, marginPct: 1 }],
      },
    ],
  });

  const cards = [
    { productId: 1, name: "Chase", rarity: "Special Illustration Rare", marketPriceCents: 10000 },
  ];

  const rip = calculateRipAnalysis({
    pullRate,
    cards,
    packCount: 3,
    totalPaidCents: 1500,
    sellingFeePct: 10,
    singleShippingCents: 200,
    minSingleSaleCents: 300,
    bulkCardCents: 2,
    trials: 2000,
    seed: 42,
  });

  assert.equal(rip.available, true);
  assert.equal(rip.expectedValuePerPackCents, 880);
  assert.equal(rip.expectedValueProductCents, 2640);
  assert.equal(rip.rarityBreakdown[0].chanceInProductPct, 27.1);
  // 95% range: 9% -> 3 * 792 = 2376c; 11% -> 3 * 968 = 2904c
  assert.equal(rip.expectedValueRangeCents.low, 2376);
  assert.equal(rip.expectedValueRangeCents.high, 2904);
});

test("no pull rate means NO expected value and NO pull chance, while resell still answers", () => {
  const result = evaluateRipOrResell({
    shelfPriceCents: 1000,
    taxRatePct: 0,
    packCount: 3,
    sealedMarketPriceCents: 2500,
    sealedLowestListingCents: 2300,
    sellingFeePct: 10,
    sealedShippingAndSuppliesCents: 500,
    targetProfitCents: 300,
    pullRate: null,
    cards: [],
  });
  assert.equal(result.rip.available, false);
  assert.equal(result.rip.expectedValuePerPackCents, null);
  assert.equal(result.rip.expectedValueProductCents, null);
  assert.equal(result.verdict, "RESELL");
  assert.match(result.reason, /rip odds are not known/i);
  // Net at market: 2500 - 250 (10%) - 500 = 1750; profit = 750 >= 300
  assert.equal(result.resell.netAtMarketCents, 1750);
  assert.equal(result.resell.profitAtMarketCents, 750);
  assert.equal(result.resell.maxStorePriceCents, 1450);
});

test("Rip or Resell verdicts: hand-worked examples for all four answers (RESELL, RIP, RIP FOR FUN ONLY, PASS)", () => {
  const pullRate = validatePullRateEntry({
    setName: "Verdict Set",
    sourceName: "Study",
    sourceUrl: "https://example.com/verdict",
    packsCounted: 2000,
    updatedDate: "2026-12-16",
    slots: [{ slotId: "rare", slotLabel: "Rare", rarities: [{ rarity: "SIR", ratePct: 10, marginPct: 1 }] }],
  });
  const cards = [{ productId: 1, name: "Big Hit", rarity: "SIR", marketPriceCents: 10000 }];
  // Rip EV per pack (10% fee, $2 ship) = 10% * $88 = $8.80; for 3 packs = $26.40 (2640c).

  // 1. RIP: pay $15, sealed market $25 (resell net after 10% + $5 = $17.50). Rip EV $26.40 > $15 AND > $17.50 -> RIP!
  const vRip = evaluateRipOrResell({
    shelfPriceCents: 1500, packCount: 3, sealedMarketPriceCents: 2500,
    sellingFeePct: 10, sealedShippingAndSuppliesCents: 500, singleShippingCents: 200,
    targetProfitCents: 200, pullRate, cards, trials: 1000,
  });
  assert.equal(vRip.verdict, "RIP");

  // 2. RESELL: pay $15, sealed market $40 (resell net = 4000 - 400 - 500 = $31.00 > rip EV $26.40) -> RESELL!
  const vResell = evaluateRipOrResell({
    shelfPriceCents: 1500, packCount: 3, sealedMarketPriceCents: 4000,
    sellingFeePct: 10, sealedShippingAndSuppliesCents: 500, singleShippingCents: 200,
    targetProfitCents: 200, pullRate, cards, trials: 1000,
  });
  assert.equal(vResell.verdict, "RESELL");

  // 3. RIP FOR FUN ONLY: pay $35, sealed market $35 (resell loses money; rip EV $26.40 < $35, >= 45% of $35) -> RIP FOR FUN ONLY!
  const vFun = evaluateRipOrResell({
    shelfPriceCents: 3500, packCount: 3, sealedMarketPriceCents: 3500,
    sellingFeePct: 10, sealedShippingAndSuppliesCents: 500, singleShippingCents: 200,
    targetProfitCents: 200, pullRate, cards, trials: 1000,
  });
  assert.equal(vFun.verdict, "RIP FOR FUN ONLY");

  // 4. PASS: pay $50 for a $35 sealed market item (overpriced; loses on resell and rip) -> PASS!
  const vPass = evaluateRipOrResell({
    shelfPriceCents: 5000, packCount: 3, sealedMarketPriceCents: 3500,
    sellingFeePct: 10, sealedShippingAndSuppliesCents: 500, singleShippingCents: 200,
    targetProfitCents: 200, pullRate, cards, trials: 1000,
  });
  assert.equal(vPass.verdict, "PASS");
});

test("grading check math, break-even PSA 10 chance, population warning, and missing inputs return no answer", () => {
  // Missing PSA 10 -> incomplete, no answer
  const incomplete = evaluateGradingCheck({
    rawPriceCents: 5000,
    psa9PriceCents: 8000,
    psa10PriceCents: null,
    gradingFeeCents: 2500,
    shippingToGraderCents: 1000,
    shippingFromGraderCents: 1500,
    sellingFeePct: 10,
    feesDate: "2026-12-16",
  });
  assert.equal(incomplete.status, "incomplete");
  assert.equal(incomplete.answer, null);
  assert.ok(incomplete.missing.includes("PSA 10 price"));

  // Hand-worked example:
  // Raw = $100 (10% fee -> net $90 = 9000c)
  // PSA 9 = $120 (10% fee -> $108 - $50 grading+ship = $58 = 5800c)
  // PSA 10 = $300 (10% fee -> $270 - $50 grading+ship = $220 = 22000c)
  // Break-even p10 = (9000 - 5800) / (22000 - 5800) = 3200 / 16200 = 19.75% -> 19.8%
  const complete = evaluateGradingCheck({
    rawPriceCents: 10000,
    psa9PriceCents: 12000,
    psa10PriceCents: 30000,
    gradingFeeCents: 2500,
    shippingToGraderCents: 1000,
    shippingFromGraderCents: 1500,
    sellingFeePct: 10,
    feesDate: "2026-12-16",
    populationMeta: { psa10Count: 400, psa9Count: 500, totalGraded: 1000 },
  });
  assert.equal(complete.status, "complete");
  assert.equal(complete.netRawCents, 9000);
  assert.equal(complete.netPsa9Cents, 5800);
  assert.equal(complete.netPsa10Cents, 22000);
  assert.equal(complete.breakEvenProb10Pct, 19.8);
  assert.equal(complete.prob10Pct, 40);
  assert.match(complete.populationWarning, /NOT your specific card's chance/i);
});

test("unverified Perfect Order pull rates stay empty; screen-photo reader collapses thumbnails into one product", async () => {
  // Point at a temporary file, never the owner's real data/pull-rates.json.
  const tmpFile = path.join(os.tmpdir(), `bosslisters-test-pull-rates-${process.pid}.json`);
  fs.writeFileSync(tmpFile, JSON.stringify({ sets: [] }));
  try {
    // No sourced and auditable pack sample is bundled yet. Keep odds empty rather
    // than presenting a remembered or invented number as community-tested data.
    assert.equal(loadBundledPullRates({ filePath: tmpFile, includePrivateOwnerOnly: true }).length, 0);
    assert.equal(loadBundledPullRates({ filePath: tmpFile, includePrivateOwnerOnly: false }).length, 0);
    assert.equal(findPullRateForSet({ setName: "Perfect Order", bundledEntries: [] }), null);
    assert.equal(findPullRateForSet({ setName: "ME04: Chaos Rising", bundledEntries: [] }), null);
  } finally {
    fs.unlinkSync(tmpFile);
  }

  // Real-world example: phone photo of computer screen showing Perfect Order 3-Pack Blister with Chikorita promo + 5 thumbnails
  const read = await readSealedProductPhoto({
    photo: Buffer.from("screen-photo-bytes"),
    generateText: async () => ({
      model: "gemini-2.5-flash",
      text: JSON.stringify({
        isPokemonSealed: true,
        isPhotoOfScreen: true,
        duplicateThumbnailsCollapsed: true,
        thumbnailCountSeen: 5,
        productName: "Perfect Order 3-Pack Blister [Chikorita]",
        setName: "Perfect Order",
        productType: "3-Pack Blister",
        packCount: 3,
        promoCards: ["Chikorita"],
        upc: null,
        visiblePrice: 14.99,
        glareOrCutoffNotes: "Slight glare on right edge of monitor",
      }),
    }),
  });
  assert.equal(read.seen.isPhotoOfScreen, true);
  assert.equal(read.seen.duplicateThumbnailsCollapsed, true);
  assert.deepEqual(read.seen.promoCards, ["Chikorita"]);

  const matched = matchSealedProduct({
    setName: read.seen.setName,
    productQuery: "Pokemon TCG: Perfect Order 3-Pack Blister with Chikorita Promo",
    groups: GROUPS,
    productsByGroup: PRODUCTS_BY_GROUP,
    pricesByGroup: PRICES_BY_GROUP,
  });
  assert.equal(matched.status, "matched");
  assert.equal(matched.selected.productId, 800001);
});

test("manual PSA 9 / PSA 10 / population entries are owner-scoped and populate rankSetCards only when provided", async () => {
  const { createIntelStore } = require("../lib/cardIntel/store");
  const mem = {};
  const ownerA = createIntelStore({ userId: "owner-a", memory: mem });
  const ownerB = createIntelStore({ userId: "owner-b", memory: mem });

  await ownerA.saveManualPrice({
    cardKey: "tcgcsv:910001",
    priceKind: "graded",
    company: "PSA",
    grade: "10",
    cents: 75000,
    sourceLink: "https://www.psacard.com/auctionprices",
    sourceDate: "2026-12-16",
  });
  const listA = await ownerA.listManualPrices("tcgcsv:910001");
  const listB = await ownerB.listManualPrices("tcgcsv:910001");
  assert.equal(listA.manualPrices.length, 1);
  assert.equal(listB.manualPrices.length, 0, "another user cannot see owner A's manual prices");

  const ranked = rankSetCards({
    products: PRODUCTS_BY_GROUP["24655"],
    prices: PRICES_BY_GROUP["24655"],
    sourceUpdatedAt: "2026-12-16T06:00:00Z",
    gradedLookup: {
      "910001": { psa10Cents: 75000, source: "Typed by you", updatedAt: "2026-12-16" },
    },
  });
  assert.equal(ranked.top3[0].psa10.cents, 75000);
  assert.equal(ranked.top3[0].psa9.cents, null, "PSA 9 stays null; never derived from raw or PSA 10");
});

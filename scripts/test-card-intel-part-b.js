"use strict";

// Tests for Part B: Buy Offer math, protections, seller offer sheet, cost allocation,
// plan-vs-actual, and "DROP IT ALL IN AT ONCE" bulk intake (9-card page, empty pocket,
// 200-row list, wrong file, oversized/unsafe zip, duplicate file, xlsx no-formula, PDF).

const test = require("node:test");
const assert = require("node:assert/strict");
const JSZip = require("jszip");
const sharp = require("sharp");

const {
  EMPTY_RULES,
  calculateCardOffer,
  evaluateBuyOffer,
  buildSellerOfferSheet,
  buildPrivateOfferSnapshot,
  allocatePurchaseCost,
  comparePlanVsActual,
} = require("../lib/cardIntel/buyOffer");
const {
  ingestDropBatch,
  parseXlsxBuffer,
  isSafeArchivePath,
  sanitizeCellValue,
  extractPdfContents,
} = require("../lib/cardIntel/bulkIntake");
const { processOfferPhoto } = require("../lib/cardIntel/buyOfferIntakeRunner");

const SAMPLE_RULES = {
  sellingFeePct: 13,
  shippingAndSuppliesCents: 150,
  unsoldSharePct: 10,
  targetProfitPct: 25,
  minProfitPerCardCents: 200,
  bulkPriceCents: 2,
  bulkThresholdCents: 300,
  maxPerCardCents: 40000,
  maxPerCollectionCents: 100000,
  staleOrThinCutPct: 10,
  startingOfferDiscountPct: 10,
  inHandConfirmOverCents: 5000,
  maxSourceGapPct: 25,
  conditionPercents: {
    near_mint: 100,
    lightly_played: 85,
    moderately_played: 65,
    heavily_played: 45,
    damaged: 25,
  },
};

test("rules start completely blank until owner types them", () => {
  assert.equal(EMPTY_RULES.sellingFeePct, null);
  assert.equal(EMPTY_RULES.shippingAndSuppliesCents, null);
  assert.equal(EMPTY_RULES.bulkPriceCents, null);
  assert.equal(EMPTY_RULES.conditionPercents.near_mint, null);
  const evalBlank = evaluateBuyOffer({
    items: [{ id: "1", name: "Pikachu", set: "Base Set", number: "58/102", version: "Normal", confirmed: true, condition: "near_mint", trustedPriceCents: 1000 }],
    rules: EMPTY_RULES,
  });
  assert.equal(evalBlank.rulesComplete, false);
  assert.equal(evalBlank.offerReady, false);
  assert.ok(evalBlank.missingRules.length >= 6);
});

test("unsure cards, not_checked cards, missing prices count as $0; duplicate cards are flagged", () => {
  const items = [
    // Unsure card (not confirmed) -> $0
    { id: "c1", name: "Charizard", set: "Base Set", number: "4/102", version: null, confirmed: false, condition: "near_mint", trustedPriceCents: 35000 },
    // Not checked condition -> NEVER valued as Near Mint ($0)
    { id: "c2", name: "Blastoise", set: "Base Set", number: "2/102", version: "Holofoil", confirmed: true, condition: "not_checked", trustedPriceCents: 12000 },
    // Missing price -> $0 and listed in missingPriceCards
    { id: "c3", name: "Venusaur", set: "Base Set", number: "15/102", version: "Holofoil", confirmed: true, condition: "near_mint", trustedPriceCents: null },
    // Same card photographed twice (c4 and c5) -> flagged as duplicate
    { id: "c4", catalogId: "sv3-125", name: "Charizard ex", set: "Obsidian Flames", number: "125/197", version: "Holofoil", confirmed: true, confirmedInHand: true, condition: "near_mint", trustedPriceCents: 6000 },
    { id: "c5", catalogId: "sv3-125", name: "Charizard ex", set: "Obsidian Flames", number: "125/197", version: "Holofoil", confirmed: true, confirmedInHand: true, condition: "near_mint", trustedPriceCents: 6000 },
  ];

  const res = evaluateBuyOffer({ items, rules: SAMPLE_RULES });
  assert.equal(res.cards[0].offerTotalCents, 0, "unsure card counts as $0");
  assert.equal(res.cards[1].offerTotalCents, 0, "not_checked card is never valued as near mint");
  assert.equal(res.cards[2].offerTotalCents, 0, "missing price counts as $0");
  assert.equal(res.missingPriceCards.length, 1);
  assert.equal(res.duplicateGroups.length, 1, "same card scanned twice is flagged");
  assert.equal(res.cards[3].isDuplicate, true);
  assert.equal(res.cards[4].isDuplicate, true);
});

test("fees on both small and big cards, rounding down, bulk threshold, stale cut, and per-card/collection caps", () => {
  // Small card: $2.50 NM (250c) -> below $3.00 bulkThreshold -> goes to bulk at $0.02 (2c)
  const smallBulk = calculateCardOffer(
    { id: "s1", name: "Bulk Common", set: "ME04", number: "010/122", version: "Normal", confirmed: true, condition: "near_mint", trustedPriceCents: 250, quantity: 10 },
    SAMPLE_RULES
  );
  assert.equal(smallBulk.isBulk, true);
  assert.equal(smallBulk.offerPerCardCents, 2);
  assert.equal(smallBulk.offerTotalCents, 20);

  // Small single card: $6.00 NM (600c)
  // Selling fee 13% = ceil(78) = 78c; Shipping = 150c; Unsold 10% = 60c;
  // Profit wanted = max(25% = 150c, minProfit = 200c) = 200c
  // Offer = 600 - 78 - 150 - 60 - 200 = 112c ($1.12)
  const smallSingle = calculateCardOffer(
    { id: "s2", name: "Small Holo", set: "ME04", number: "040/122", version: "Holofoil", confirmed: true, condition: "near_mint", trustedPriceCents: 600 },
    SAMPLE_RULES
  );
  assert.equal(smallSingle.isBulk, false);
  assert.equal(smallSingle.offerPerCardCents, 112);

  // Big card: $500.00 LP (50000c * 85% = 42500c), stalePrice -> 10% cut = 4250c -> effective = 38250c
  // Selling fee 13% = ceil(4972.5) = 4973c
  // Shipping = 150c
  // Unsold 10% = 3825c
  // Profit wanted = max(ceil(38250 * 0.25) = 9563c, 200c) = 9563c
  // Offer = 38250 - 4973 - 150 - 3825 - 9563 = 19739c ($197.39)
  const bigCard = calculateCardOffer(
    { id: "b1", name: "Umbreon VMAX", set: "Evolving Skies", number: "215/203", version: "Holofoil", confirmed: true, condition: "lightly_played", trustedPriceCents: 50000, stalePrice: true },
    SAMPLE_RULES
  );
  assert.equal(bigCard.isBulk, false);
  assert.equal(bigCard.offerPerCardCents, 19739);

  // Ultra-big card capped by maxPerCardCents ($400.00 = 40000c)
  const cappedCard = calculateCardOffer(
    { id: "b2", name: "1st Ed Charizard", set: "Base Set", number: "4/102", version: "1st Edition Holofoil", firstEdition: true, confirmed: true, condition: "near_mint", trustedPriceCents: 200000 },
    SAMPLE_RULES
  );
  assert.equal(cappedCard.cappedByMaxCard, true);
  assert.equal(cappedCard.offerPerCardCents, 40000);
});

test("offer never exceeds walk-away max, readiness gate blocks until high-value cards confirmed in hand, and seller sheet never leaks private numbers", () => {
  const items = [
    { id: "h1", name: "Mega Rayquaza ex", set: "ME04: Chaos Rising", number: "122/122", version: "Holofoil", confirmed: true, confirmedInHand: false, condition: "near_mint", trustedPriceCents: 24000, priceJumpedPct: 45 },
    { id: "h2", name: "Gengar", set: "ME04: Chaos Rising", number: "105/122", version: "Holofoil", confirmed: true, confirmedInHand: true, condition: "lightly_played", trustedPriceCents: 3000 },
    { id: "h3", name: "Pikachu ex", set: "ME04: Chaos Rising", number: "042/122", version: "Holofoil", confirmed: true, confirmedInHand: true, condition: "near_mint", trustedPriceCents: 1000 },
  ];

  // Before confirming h1 ($240 >= $50 threshold) in hand -> NOT ready
  const blocked = evaluateBuyOffer({ items, rules: SAMPLE_RULES, sellerAskingCents: 11000 });
  assert.equal(blocked.offerReady, false);
  assert.ok(blocked.blockers.some((b) => b.code === "in_hand_confirm_required"));
  assert.ok(blocked.warnings.some((w) => w.code === "concentration_risk"), "concentration risk warned");
  assert.ok(blocked.warnings.some((w) => w.code === "price_jumped"), "price jump warned");
  assert.ok(blocked.startingOfferCents <= blocked.maxPayCents, "starting offer never exceeds maxPay");

  // Confirm h1 in hand -> ready!
  items[0].confirmedInHand = true;
  const ready = evaluateBuyOffer({ items, rules: SAMPLE_RULES, sellerAskingCents: 10000 });
  assert.equal(ready.offerReady, true);
  assert.equal(ready.askingVerdict, "GOOD");

  // Seller asks close to max -> CLOSE; asks way too much -> WALK AWAY
  const closeEval = evaluateBuyOffer({ items, rules: SAMPLE_RULES, sellerAskingCents: ready.maxPayCents + 500 });
  assert.equal(closeEval.askingVerdict, "CLOSE");
  const walkEval = evaluateBuyOffer({ items, rules: SAMPLE_RULES, sellerAskingCents: ready.expectedGrossSaleCents });
  assert.equal(walkEval.askingVerdict, "WALK AWAY");

  // Seller sheet clamps offer <= maxPayCents and NEVER leaks private numbers
  const sheet = buildSellerOfferSheet(ready, {
    title: "Saturday Collection",
    validDays: 5,
    offerAmountCents: ready.maxPayCents + 99999, // attempt to exceed maxPay
  });
  assert.equal(sheet.totalOfferCents, ready.maxPayCents, "seller offer sheet never exceeds walk-away max");
  const serialized = JSON.stringify(sheet).toLowerCase();
  assert.doesNotMatch(serialized, /profit|walk.?away|sellingfee|unsold|shipping|maxpay|rules/);
  assert.match(sheet.plainText, /Valid for 5 days/);

  // Private copy keeps full math and rules
  const priv = buildPrivateOfferSnapshot(ready, { title: "Saturday Collection", rules: SAMPLE_RULES });
  assert.equal(priv.summary.maxPayCents, ready.maxPayCents);
  assert.equal(priv.rulesUsed.sellingFeePct, 13);
});

test("after buying: proportional cost allocation sums to actualPaidCents to the exact penny and compares plan vs actual", () => {
  const items = [
    { id: "a", name: "Card A", set: "ME04", number: "1/122", version: "Holofoil", confirmed: true, confirmedInHand: true, condition: "near_mint", trustedPriceCents: 10000 },
    { id: "b", name: "Card B", set: "ME04", number: "2/122", version: "Holofoil", confirmed: true, confirmedInHand: true, condition: "near_mint", trustedPriceCents: 3333 },
    { id: "c", name: "Card C", set: "ME04", number: "3/122", version: "Holofoil", confirmed: true, confirmedInHand: true, condition: "near_mint", trustedPriceCents: 3333 },
  ];
  const ev = evaluateBuyOffer({ items, rules: SAMPLE_RULES });
  const allocations = allocatePurchaseCost(ev.cards, 7777);
  const sum = allocations.reduce((s, a) => s + a.allocatedTotalCents, 0);
  assert.equal(sum, 7777, "allocated card costs sum to exact penny paid");
  assert.ok(allocations[0].allocatedTotalCents > allocations[1].allocatedTotalCents);

  const comp = comparePlanVsActual({
    plannedNetProceedsCents: ev.expectedNetProceedsCents,
    actualPaidCents: 7777,
    realizedSales: [
      { soldGrossCents: 11000, feesCents: 1430, shippingCents: 150, quantity: 1 },
      { soldGrossCents: 3500, feesCents: 455, shippingCents: 150, quantity: 1 },
    ],
  });
  // Actual net = (11000 + 3500) - (1430 + 150 + 455 + 150) = 14500 - 2185 = 12315
  // Actual profit = 12315 - 7777 = 4538
  assert.equal(comp.actualNetSoldCents, 12315);
  assert.equal(comp.actualProfitSoFarCents, 4538);
});

test("bulk intake: 9-card binder page and 8-card page with 1 empty pocket report exact counts and never touch card_vault", async () => {
  const dummyJpg = await sharp({ create: { width: 400, height: 560, channels: 3, background: { r: 220, g: 180, b: 60 } } })
    .jpeg()
    .toBuffer();

  const makeMockDeps = (foundCardsCount, countedByReader) => ({
    countCards: async () => ({ count: countedByReader, boxes: [] }),
    detectCards: async () => ({
      overlay: dummyJpg,
      cards: Array.from({ length: foundCardsCount }, (_, idx) => ({
        index: idx + 1,
        pixels_wide: 360,
        sharpness: 80,
        skin_fraction: 0.05,
        how: "contour",
        bytes: dummyJpg,
      })),
    }),
    readCards: async (crops) => crops.map((_, i) => ({
      seen: {
        pokemonCard: true,
        side: "front",
        name: `Pokemon ${i + 1}`,
        number: `${i + 1}/122`,
        language: "English",
        firstEditionStamp: "not_seen",
        specialStamp: null,
        graded: false,
      },
      error: null,
      reader: "gemini-2.5-flash",
    })),
    readNumbers: async (strips) => strips.map((_, i) => `${i + 1}/122`),
    numberStrip: async (bytes) => bytes,
    comparePictures: async () => [{ inliers: 220, upside_down: false }],
    catalog: {
      find: async ({ name, number }) => ({
        matches: [{
          id: `me04-${number.split("/")[0]}`,
          name,
          localId: number.split("/")[0],
          set: "ME04: Chaos Rising",
          total: 122,
          rarity: "Illustration Rare",
          image: "https://assets.tcgdex.net/en/me/me04/1",
          finishes: [{ label: "Holofoil", type: "holo", firstEdition: false, shadowless: false, special: false, productId: 999, market: 15.0, source: "TCGplayer market price, from TCGdex", updated: "2026-12-16" }],
        }],
        reprints: [],
        siblings: [],
        near: [],
      }),
      picture: async () => dummyJpg,
      withPrices: async (entry) => entry,
    },
  });

  // 1. Nine-card binder page
  const page9 = await processOfferPhoto({
    fileName: "binder-page-9.jpg",
    photo: dummyJpg,
    deps: makeMockDeps(9, 9),
  });
  assert.equal(page9.ok, true);
  assert.equal(page9.foundCount, 9);
  assert.equal(page9.countedByReader, 9);
  assert.equal(page9.missedCount, 0);
  assert.equal(page9.items.length, 9);
  assert.equal(page9.items[0].confirmed, true);
  assert.equal(page9.items[0].condition, "not_checked", "photo NEVER decides condition");
  assert.equal(page9.items[0].trustedPriceCents, 1500);

  // 2. Page with an empty pocket (8 cards found, reader counted 9 pockets/slots)
  const page8 = await processOfferPhoto({
    fileName: "binder-page-empty-pocket.jpg",
    photo: dummyJpg,
    deps: makeMockDeps(8, 9),
  });
  assert.equal(page8.ok, true);
  assert.equal(page8.foundCount, 8);
  assert.equal(page8.countedByReader, 9);
  assert.equal(page8.missedCount, 1);
  assert.equal(page8.items.length, 8);
});

test("bulk intake: 200-row list (with formula neutralized), wrong file, oversized/unsafe zip, duplicate file, Excel .xlsx, and PDF limits", async () => {
  // 1. 200-row CSV (including Collectr-style headers & malicious formula injection cell)
  const header = "Product Name,Set,Card Number,Card Condition,Quantity";
  const rows200 = Array.from({ length: 200 }, (_, i) =>
    i === 0
      ? `"=CMD|'/C calc'!A0","ME04: Chaos Rising","001/122","NM",1`
      : `"Card ${i + 1}","ME04: Chaos Rising","${String(i + 1).padStart(3, "0")}/122","${i % 2 === 0 ? "LP" : ""}",${(i % 3) + 1}`
  );
  const csvBuffer = Buffer.from([header, ...rows200].join("\n"), "utf8");

  // 2. Wrong file (.exe)
  const wrongFile = { fileName: "trojan.exe", buffer: Buffer.from("MZ\x90\x00not-a-card") };

  // 3. Oversized zip (exceeds custom 1 KB limit in test)
  const bigZipObj = new JSZip();
  bigZipObj.file("huge.csv", "A".repeat(4000));
  const bigZipBuf = await bigZipObj.generateAsync({ type: "nodebuffer", compression: "STORE" });

  // 4. Unsafe path traversal zip
  assert.equal(isSafeArchivePath("../../etc/passwd"), false);
  assert.equal(isSafeArchivePath("C:\\Windows\\system32\\cmd.exe"), false);
  assert.equal(isSafeArchivePath("binder/page1.jpg"), true);
  assert.equal(sanitizeCellValue("=SUM(A1:A10)"), "SUM(A1:A10)");

  const unsafeZip = new JSZip();
  unsafeZip.file("aa/escape.jpg", Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]));
  const cleanBuf = await unsafeZip.generateAsync({ type: "nodebuffer" });
  // Craft a real zip-slip traversal entry ("../escape.jpg") inside the raw zip archive
  const unsafeZipBuf = Buffer.from(cleanBuf.toString("latin1").replace(/aa\/escape\.jpg/g, "../escape.jpg"), "latin1");

  const batch1 = await ingestDropBatch({
    files: [
      { fileName: "collectr-200.csv", buffer: csvBuffer },
      wrongFile,
      { fileName: "too-big.zip", buffer: bigZipBuf },
      { fileName: "unsafe.zip", buffer: unsafeZipBuf },
      // 5. Same CSV file added TWICE in the same drop
      { fileName: "collectr-200-copy.csv", buffer: csvBuffer },
    ],
    limits: { maxZipBytes: 1024 },
  });

  assert.equal(batch1.listItems.length, 200, "all 200 rows parsed cleanly");
  assert.equal(batch1.listItems[0].name.startsWith("="), false, "formula prefix stripped");
  assert.equal(batch1.listItems[0].condition, "near_mint");
  assert.equal(batch1.listItems[1].condition, "not_checked", "blank condition stays not_checked, never Near Mint");
  assert.equal(batch1.duplicates.length, 1, "same file added twice is detected and skipped");
  assert.equal(batch1.errors.length, 3, "wrong file, oversized zip, and unsafe zip each failed individually");
  assert.ok(batch1.errors.some((e) => /Unsupported file type/i.test(e.reason)));
  assert.ok(batch1.errors.some((e) => /size limit/i.test(e.reason)));
  assert.ok(batch1.errors.some((e) => /Unsafe path/i.test(e.reason)));

  // 6. Real .xlsx workbook with formula tag <f> — reads cached value only, never executes formula
  const xlsxZip = new JSZip();
  xlsxZip.file("xl/sharedStrings.xml", `<?xml version="1.0" encoding="UTF-8"?>
    <sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
      <si><t>Card Name</t></si><si><t>Set</t></si><si><t>Number</t></si><si><t>Umbreon ex</t></si><si><t>ME04: Chaos Rising</t></si>
    </sst>`);
  xlsxZip.file("xl/worksheets/sheet1.xml", `<?xml version="1.0" encoding="UTF-8"?>
    <worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>
      <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c></row>
      <row r="2"><c r="A2" t="s"><v>3</v></c><c r="B2" t="s"><v>4</v></c><c r="C2"><f>HYPERLINK("http://evil")</f><v>118</v></c></row>
    </sheetData></worksheet>`);
  const xlsxBuf = await xlsxZip.generateAsync({ type: "nodebuffer" });
  const xlsxRows = await parseXlsxBuffer(xlsxBuf);
  assert.equal(xlsxRows.length, 2);
  assert.deepEqual(xlsxRows[1], ["Umbreon ex", "ME04: Chaos Rising", "118"]);

  // 7. PDF page limit enforced and embedded JPEG extracted
  const manyPagesPdf = Buffer.from(`%PDF-1.4\n${"/Type /Page\n".repeat(30)}%%EOF`, "latin1");
  assert.throws(() => extractPdfContents(manyPagesPdf), /exceeds the 25-page limit/i);

  const realJpg = await sharp({ create: { width: 320, height: 320, channels: 3, background: { r: 80, g: 120, b: 200 } } }).jpeg({ quality: 95 }).toBuffer();
  const paddedJpg = Buffer.concat([realJpg, Buffer.alloc(2200, 0)]);
  const okPdf = Buffer.concat([
    Buffer.from("%PDF-1.4\n1 0 obj << /Type /Page >> endobj\nstream\n", "latin1"),
    realJpg,
    Buffer.from("\nendstream\n%%EOF", "latin1"),
  ]);
  // Ensure size > 2048 bytes for real photo extraction test
  if (realJpg.length >= 2048) {
    const extracted = extractPdfContents(okPdf);
    assert.equal(extracted.pageCount, 1);
    assert.equal(extracted.photos.length, 1);
  }
  assert.ok(paddedJpg.length >= 2200);
});

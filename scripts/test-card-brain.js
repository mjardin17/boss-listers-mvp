// Comprehensive unit tests for CARD BRAIN (Parts 1-9).
// Uses clearly marked local fixtures only — ZERO network calls, ZERO model/image downloads,
// ZERO database mutations.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const { createBrainStore } = require("../lib/cardBrain/store");
const { getPictureMemoryStatus, rankPictureMatches, buildSetupCommand } = require("../lib/cardBrain/pictureMemory");
const { recordOwnerConfirmation, findCorrectionHint, computeWrongFields } = require("../lib/cardBrain/corrections");
const { computeConfidenceCalibration, evaluateConfidencePolicy, policyForCard } = require("../lib/cardBrain/confidence");
const { analyzeCardPriceHistory, planTcgcsvArchiveDays, parseArchiveDayRows } = require("../lib/cardBrain/priceMemory");
const { matchOffersToOwnEbaySales, generateBuyingRuleSuggestions, applyApprovedRuleSuggestion } = require("../lib/cardBrain/resultMemory");
const { evaluateVersionChange, assertDisjointTrainEval, buildReportCard } = require("../lib/cardBrain/reportCard");
const { checkForNewSets, shouldCheckNewSets } = require("../lib/cardBrain/newSets");
const { sanitizeGradeHint } = require("../lib/cardBrain/gradeHint");
const { buildEmpireCardBrainReport } = require("../lib/cardBrain/empireLessons");
const { createIntelStore } = require("../lib/cardIntel/store");
const { assess } = require("../lib/cardBatch/assess");
const { identifyCards, reviewCard } = require("../lib/cardBatch/service");
const vaultLib = require("../lib/cardVault");

const PYTHON = process.env.PYTHON_BIN || (process.platform === "win32" ? "python" : "python3");
const HAS_PYTHON_VISION = spawnSync(PYTHON, ["-c", "import cv2, numpy, PIL"], { encoding: "utf8" }).status === 0;
const OWNER_A = "11111111-1111-4111-8111-111111111111";
const OWNER_B = "22222222-2222-4222-8222-222222222222";

// ---------------------------------------------------------------------------
// 1. A fix is remembered, hints "You fixed this one before", newer wins, and undo/delete works
// ---------------------------------------------------------------------------
test("1. a fix is remembered, newer answer wins, and one wrong tap can be undone", async () => {
  const memory = {};
  const store = createBrainStore({ userId: OWNER_A, memory });

  const first = await recordOwnerConfirmation({
    store,
    confirmedByOwner: true,
    source: "owner_confirmed",
    cardId: "card-1",
    readSnapshot: { name: "Charizard", number: "4/102", set: "Base Set", variant: "Holofoil" },
    confirmedSnapshot: { name: "Charizard", number: "4/130", set: "Base Set 2", variant: "Holofoil" },
    readerUsed: "gemini",
    initialConfidence: "high",
    photoFingerprint: [1, 0, 0, 0],
    split: "train",
    createdAt: "2026-12-01T10:00:00.000Z",
  });
  assert.equal(first.correction.was_right, false);
  assert.deepEqual(first.correction.wrong_fields.sort(), ["number", "set"]);

  // Close photo triggers "You fixed this one before"
  let list = (await store.listCorrections()).corrections;
  let hint = findCorrectionHint({ corrections: list, photoFingerprint: [0.99, 0.05, 0, 0] });
  assert.ok(hint);
  assert.equal(hint.message, "You fixed this one before");
  assert.equal(hint.suggested.set, "Base Set 2");
  assert.equal(hint.advisoryOnly, true);

  // Same mistake pattern (even without photo fingerprint) also hints
  const mistakeHint = findCorrectionHint({
    corrections: list,
    readSnapshot: { name: "Charizard", number: "4/102" },
    readerUsed: "gemini",
  });
  assert.ok(mistakeHint);
  assert.equal(mistakeHint.message, "You fixed this one before");
  assert.equal(mistakeHint.suggested.number, "4/130");

  // Newer answer wins over older answer
  const newer = await recordOwnerConfirmation({
    store,
    confirmedByOwner: true,
    source: "owner_confirmed",
    cardId: "card-2",
    readSnapshot: { name: "Charizard", number: "4/102", set: "Base Set", variant: "Holofoil" },
    confirmedSnapshot: { name: "Charizard", number: "4/102", set: "Celebrations Classic Collection", variant: "Holofoil" },
    readerUsed: "gemini",
    initialConfidence: "medium",
    photoFingerprint: [0.995, 0.01, 0, 0],
    split: "train",
    createdAt: "2026-12-10T10:00:00.000Z",
  });
  list = (await store.listCorrections()).corrections;
  hint = findCorrectionHint({ corrections: list, photoFingerprint: [0.99, 0.05, 0, 0] });
  assert.equal(hint.matchedCorrectionId, newer.correction.id);
  assert.equal(hint.suggested.set, "Celebrations Classic Collection");

  // Undo one wrong tap: newer answer disappears and older confirmed memory resumes
  await store.undoCorrection(newer.correction.id);
  list = (await store.listCorrections()).corrections;
  assert.equal(list.length, 1);
  hint = findCorrectionHint({ corrections: list, photoFingerprint: [0.99, 0.05, 0, 0] });
  assert.equal(hint.matchedCorrectionId, first.correction.id);

  // Undo the remaining one -> no hint left
  await store.undoCorrection(first.correction.id);
  list = (await store.listCorrections()).corrections;
  assert.equal(list.length, 0);
  assert.equal(findCorrectionHint({ corrections: list, photoFingerprint: [1, 0, 0, 0] }), null);

  // Delete permanently removes
  await store.deleteCorrection(first.correction.id);
  const all = (await store.listCorrections({ includeUndone: true })).corrections;
  assert.equal(all.some((r) => r.id === first.correction.id), false);
});

// ---------------------------------------------------------------------------
// 2. An AI answer never becomes a lesson
// ---------------------------------------------------------------------------
test("2. an AI answer or unconfirmed guess never becomes a lesson", async () => {
  const memory = {};
  const store = createBrainStore({ userId: OWNER_A, memory });

  await assert.rejects(
    recordOwnerConfirmation({
      store,
      confirmedByOwner: false,
      source: "ai_guess",
      readSnapshot: { name: "Pikachu", number: "58/102", set: "Base Set" },
      confirmedSnapshot: { name: "Pikachu", number: "58/102", set: "Base Set" },
    }),
    /never become/i
  );

  await assert.rejects(
    recordOwnerConfirmation({
      store,
      confirmedByOwner: true,
      source: "ai_reader",
      confirmedSnapshot: { name: "Pikachu", number: "58/102", set: "Base Set" },
    }),
    /never become/i
  );

  await assert.rejects(
    store.saveCorrection({ source: "ai_guess", confirmedSnapshot: { name: "Pikachu" } }),
    /owner-confirmed/i
  );

  // Even if rogue AI rows were passed directly to hint/confidence/report/Empire, they are ignored
  const rogueAiRows = [
    { id: "ai-1", source: "ai_guess", was_right: true, initial_confidence: "high", confirmed_snapshot: { name: "Pikachu" }, wrong_fields: ["set"], created_at: new Date().toISOString() },
  ];
  assert.equal(findCorrectionHint({ corrections: rogueAiRows, readSnapshot: { name: "Pikachu" } }), null);
  assert.equal(computeConfidenceCalibration(rogueAiRows).checkedCount, 0);
  assert.equal(buildEmpireCardBrainReport({ corrections: rogueAiRows }).counts.cardsChecked, 0);
});

// ---------------------------------------------------------------------------
// 3. Another owner sees nothing (both in-memory and local private disk storage)
// ---------------------------------------------------------------------------
test("3. another owner sees nothing across every Card Brain memory", async () => {
  const memory = {};
  const storeA = createBrainStore({ userId: OWNER_A, memory });
  const storeB = createBrainStore({ userId: OWNER_B, memory });

  const saved = await recordOwnerConfirmation({
    store: storeA,
    confirmedByOwner: true,
    source: "owner_confirmed",
    readSnapshot: { name: "Mew", number: "1/10", set: "Set A" },
    confirmedSnapshot: { name: "Mew", number: "2/10", set: "Set B" },
    split: "train",
  });
  await storeA.addWatchlistItem({ cardKey: "mew-1", name: "Mew" });
  await storeA.upsertPriceHistory([{ cardKey: "mew-1", snapshotDate: "2026-12-10", marketPrice: 25.5 }]);
  await storeA.saveConfidencePolicy({ policy: { pictureMatchMin: 150, forceAskOwner: true } });
  await storeA.saveResult({ cardKey: "mew-1", actualSoldCents: 2000, expectedSaleCents: 2500, source: "owner_real_sale" });

  // Owner B sees NOTHING and cannot undo or delete Owner A's memories
  assert.equal((await storeB.listCorrections()).corrections.length, 0);
  assert.equal((await storeB.listWatchlist()).watchlist.length, 0);
  assert.equal((await storeB.listPriceHistory()).rows.length, 0);
  assert.equal((await storeB.getConfidencePolicy()).policy, null);
  assert.equal((await storeB.listResults()).results.length, 0);
  assert.equal((await storeB.undoCorrection(saved.correction.id)).notFound, true);
  assert.equal((await storeB.deleteCorrection(saved.correction.id)).notFound, true);
  assert.equal((await storeA.listCorrections()).corrections.length, 1);

  // Also test local private disk store isolation
  const localRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bl-brain-iso-"));
  try {
    const diskA = createBrainStore({ userId: OWNER_A, localRoot });
    const diskB = createBrainStore({ userId: OWNER_B, localRoot });
    await recordOwnerConfirmation({
      store: diskA,
      confirmedByOwner: true,
      source: "owner_confirmed",
      confirmedSnapshot: { name: "Lugia", number: "9/111", set: "Neo Genesis" },
    });
    assert.equal((await diskA.listCorrections()).corrections.length, 1);
    assert.equal((await diskB.listCorrections()).corrections.length, 0);
  } finally {
    fs.rmSync(localRoot, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 4. Same-art cards stay unsure; picture memory alone never makes a match sure; works when AI readers are down
// ---------------------------------------------------------------------------
test("4. same-art cards stay unsure and picture memory works when AI readers are down", async () => {
  // Rank two cards with identical artwork vectors
  const ranked = rankPictureMatches([1, 0, 0, 0], [
    { id: "base1-4", name: "Charizard", set: "Base Set", localId: "4", total: 102, artGroup: "zard-base", vector: [1, 0, 0, 0] },
    { id: "cel25cc-CC002", name: "Charizard", set: "Celebrations Classic Collection", localId: "CC002", total: 25, artGroup: "zard-base", vector: [0.99, 0.14, 0, 0] },
  ]);
  assert.equal(ranked.canConfirmAlone, false);
  assert.equal(ranked.sameArtAmbiguous, true);

  // assess() with sameArtAmbiguous never outputs high confidence
  const card = {
    id: "sv03-125", name: "Charizard ex", localId: "125", set: "Obsidian Flames", setId: "sv03", total: 197, rarity: "Double rare", image: null,
    finishes: [{ label: "Holofoil", type: "holo", firstEdition: false, shadowless: false, special: false, productId: 1, market: 4.5, source: "TCGdex" }],
  };
  const sameArtEval = assess({
    seen: { pokemonCard: true, side: "front", name: "Charizard ex", number: "125/197", language: "English", firstEditionStamp: "not_seen", specialStamp: null, graded: false },
    secondNumber: "125/197",
    found: { matches: [card], reprints: [] },
    pictures: { "sv03-125": 320 },
    crop: { pixels_wide: 700, sharpness: 400, skin_fraction: 0, how: "outline" },
    sameArtAmbiguous: true,
  });
  assert.notEqual(sameArtEval.confidence, "high");
  assert.ok(sameArtEval.flags.some((f) => f.code === "same_art_unsure"));

  // Works when free AI readers are down: offers top-10 from picture memory + SIFT, leaves fields blank & confidence low
  const vault = vaultLib.createVault(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "bl-brain-down-")), "vault.json"));
  const saved = vaultLib.addCard(vault, {
    id: "card-offline-1",
    frontImage: "u1/front.jpg",
    onHand: 1,
    listed: 0,
    location: "Unassigned",
    fields: {
      cardGame: "Pokémon", player: null, set: null, cardNumber: null, rarity: null, variant: null,
      scan: { state: "found", crop: { pixels_wide: 700, sharpness: 400, skin_fraction: 0, how: "outline" }, flags: [], choices: [], pickedId: null, soldComps: { status: "off", sales: [] }, forSale: false, drafts: null },
    },
  });

  const deps = {
    catalog: {
      find: async () => ({ matches: [], reprints: [] }),
      sameName: async () => [],
      byIds: async () => [
        { ...card, id: "base1-4", name: "Charizard", set: "Base Set", localId: "4", total: 102 },
        { ...card, id: "cel25cc-CC002", name: "Charizard", set: "Celebrations Classic Collection", localId: "CC002", total: 25 },
      ],
      picture: async () => Buffer.from("ref"),
      withPrices: async (e) => e,
    },
    comparePictures: async (_c, refs) => refs.map(() => ({ inliers: 0, upside_down: false })),
    closestPictures: async () => [{ score: 140, listed: true }, { score: 135, listed: true }],
    readCards: async () => [{ seen: null, error: "503 free AI reader down", reader: null }],
    numberStrip: async (b) => b,
    readNumbers: async () => [],
    turnOver: async (b) => b,
    upload: async (n) => n,
    download: async () => Buffer.from("photo-bytes"),
    getCard: async (id) => vaultLib.getCard(vault, id),
    updateCard: async (id, patch) => vaultLib.updateCard(vault, id, patch),
    pictureMemory: {
      search: async () => ({
        ok: true,
        setup: true,
        canConfirmAlone: false,
        sameArtAmbiguous: true,
        matches: [
          { id: "base1-4", name: "Charizard", set: "Base Set", localId: "4", total: 102, score: 0.96, closeToTop: true },
          { id: "cel25cc-CC002", name: "Charizard", set: "Celebrations Classic Collection", localId: "CC002", total: 25, score: 0.95, closeToTop: true },
        ],
      }),
    },
  };

  const [out] = await identifyCards({ cardIds: [saved.id], deps });
  assert.equal(out.fields.scan.confidence, "low");
  assert.equal(out.fields.player, null, "picture memory alone must never fill in card fields");
  assert.equal(out.fields.set, null);
  assert.equal(out.fields.scan.pickedId, null);
  assert.equal(out.fields.scan.choices.length, 2);
  assert.ok(out.fields.scan.flags.some((f) => f.code === "picture_memory_choices"));
  assert.ok(out.fields.scan.flags.some((f) => f.code === "same_art_unsure"));
  assert.equal(out.fields.scan.evidence.pictureMemoryCanConfirmAlone, false);
});

// ---------------------------------------------------------------------------
// 5. Picture memory missing leaves scanning as before and says "picture memory not set up"
// ---------------------------------------------------------------------------
test("5. picture memory missing says 'picture memory not set up' and leaves scanning as before", async () => {
  const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), "bl-empty-pm-"));
  try {
    const status = await getPictureMemoryStatus({ memoryDir: emptyDir });
    assert.equal(status.setup, false);
    assert.equal(status.message, "picture memory not set up");

    const vault = vaultLib.createVault(path.join(emptyDir, "vault.json"));
    const saved = vaultLib.addCard(vault, {
      id: "card-nomem-1",
      frontImage: "u1/front.jpg",
      onHand: 1,
      listed: 0,
      location: "Unassigned",
      fields: {
        cardGame: "Pokémon", player: null, set: null, cardNumber: null, rarity: null, variant: null,
        scan: { state: "found", crop: { pixels_wide: 700, sharpness: 400, skin_fraction: 0, how: "outline" }, flags: [], choices: [], pickedId: null, soldComps: { status: "off", sales: [] }, forSale: false, drafts: null },
      },
    });
    const charizardEx = {
      id: "sv03-125", name: "Charizard ex", localId: "125", set: "Obsidian Flames", setId: "sv03", total: 197, rarity: "Double rare", image: null,
      finishes: [{ label: "Holofoil", type: "holo", firstEdition: false, shadowless: false, special: false, productId: 1, market: 4.48, source: "TCGdex" }],
    };
    const deps = {
      catalog: { find: async () => ({ matches: [charizardEx], reprints: [] }), sameName: async () => [], picture: async () => Buffer.from("ref"), withPrices: async (e) => e },
      comparePictures: async (_c, refs) => refs.map(() => ({ inliers: 300, upside_down: false })),
      closestPictures: async () => [],
      readCards: async () => [{ seen: { pokemonCard: true, side: "front", name: "Charizard ex", number: "125/197", language: "English", firstEditionStamp: "not_seen", specialStamp: null, graded: false }, error: null, reader: "gemini" }],
      numberStrip: async (b) => b,
      readNumbers: async () => ["125/197"],
      turnOver: async (b) => b,
      upload: async (n) => n,
      download: async () => Buffer.from("photo"),
      getCard: async (id) => vaultLib.getCard(vault, id),
      updateCard: async (id, patch) => vaultLib.updateCard(vault, id, patch),
      pictureMemory: { search: async () => ({ ok: true, setup: false, message: "picture memory not set up", matches: [] }) },
    };
    const [identified] = await identifyCards({ cardIds: [saved.id], deps });
    assert.equal(identified.fields.scan.confidence, "high");
    assert.equal(identified.fields.player, "Charizard ex");
    assert.equal(identified.fields.set, "Obsidian Flames");
  } finally {
    fs.rmSync(emptyDir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 6 & 7. Confidence math by hand & under 30 cards says "still learning"
// ---------------------------------------------------------------------------
test("6 & 7. confidence math by hand (47 of 50) and under 30 cards says 'still learning'", () => {
  const mkRow = (i, wasRight, extra = {}) => ({
    id: `c-${i}`,
    source: "owner_confirmed",
    was_right: wasRight,
    initial_confidence: "high",
    reader_used: i < 30 ? "gemini" : "groq",
    set_age_bucket: i < 20 ? "vintage_wotc" : "current_sv_plus",
    finish: i < 10 ? "Reverse Holofoil" : "Holofoil",
    photo_quality: i < 5 ? "blurry" : "good",
    undone_at: null,
    created_at: "2026-12-10T12:00:00.000Z",
    ...extra,
  });

  // 29 checked cards -> "still learning"
  const twentyNine = Array.from({ length: 29 }, (_, i) => mkRow(i, true));
  const cal29 = computeConfidenceCalibration(twentyNine);
  assert.equal(cal29.checkedCount, 29);
  assert.equal(cal29.stillLearning, true);
  assert.equal(cal29.headline, "still learning");
  assert.equal(cal29.sure.label, "still learning");

  // 50 checked sure cards, 47 right, 3 wrong -> exact hand math: "right 47 of 50 times", 94.0%
  const fifty = Array.from({ length: 50 }, (_, i) => mkRow(i, i >= 3));
  const cal50 = computeConfidenceCalibration(fifty);
  assert.equal(cal50.stillLearning, false);
  assert.equal(cal50.sure.right, 47);
  assert.equal(cal50.sure.wrong, 3);
  assert.equal(cal50.sure.total, 50);
  assert.equal(cal50.sure.ratePct, 94);
  assert.equal(cal50.headline, "right 47 of 50 times");

  // Verify reader breakdown by hand: gemini had indices 0..29 (3 wrong, 27 right of 30 -> 90%), groq had 20/20 -> 100%
  const gemini = cal50.byReader.find((r) => r.key === "gemini");
  const groq = cal50.byReader.find((r) => r.key === "groq");
  assert.equal(gemini.right, 27);
  assert.equal(gemini.total, 30);
  assert.equal(gemini.ratePct, 90);
  assert.equal(groq.right, 20);
  assert.equal(groq.total, 20);
  assert.equal(groq.label, "still learning");

  // Verify finish breakdown: Reverse Holofoil had indices 0..9 (3 wrong, 7 right of 10 -> 70%)
  const rev = cal50.byFinish.find((f) => f.key === "Reverse Holofoil");
  assert.equal(rev.right, 7);
  assert.equal(rev.total, 10);
  assert.equal(rev.ratePct, 70);
});

// ---------------------------------------------------------------------------
// 8. Stricter yes, looser no (one-way confidence ratchet)
// ---------------------------------------------------------------------------
test("8. confidence becomes stricter by itself, never looser without owner yes", () => {
  // 40 sure cards, only 30 right (75%) -> must auto-tighten!
  const sloppy = Array.from({ length: 40 }, (_, i) => ({
    id: `s-${i}`,
    source: "owner_confirmed",
    was_right: i < 30,
    initial_confidence: "high",
    reader_used: "gemini",
    set_age_bucket: "current_sv_plus",
    finish: "Holofoil",
    photo_quality: "good",
    undone_at: null,
  }));
  const calBad = computeConfidenceCalibration(sloppy);
  const tightened = evaluateConfidencePolicy({ currentPolicy: null, calibration: calBad, ownerApprovedLoosen: false });
  assert.equal(tightened.tightened, true);
  assert.equal(tightened.policy.forceAskOwner, true);
  assert.ok(tightened.policy.pictureMatchMin > 90);

  // Tightened policy actually downgrades "high" -> "medium" in assess()
  const card = {
    id: "sv03-125", name: "Charizard ex", localId: "125", set: "Obsidian Flames", setId: "sv03", total: 197, rarity: "Double rare", image: null,
    finishes: [{ label: "Holofoil", type: "holo", firstEdition: false, shadowless: false, special: false, productId: 1, market: 4.5, source: "TCGdex" }],
  };
  const cardPolicy = policyForCard(tightened.policy, { reader: "gemini", finish: "Holofoil" });
  const assessed = assess({
    seen: { pokemonCard: true, side: "front", name: "Charizard ex", number: "125/197", language: "English", firstEditionStamp: "not_seen", specialStamp: null, graded: false },
    secondNumber: "125/197",
    found: { matches: [card], reprints: [] },
    pictures: { "sv03-125": 300 },
    crop: { pixels_wide: 700, sharpness: 400, skin_fraction: 0, how: "outline" },
    confidencePolicy: cardPolicy,
  });
  assert.equal(assessed.confidence, "medium");
  assert.ok(assessed.flags.some((f) => f.code === "confidence_tightened"));

  // Later accuracy improves to 49/50 (98%) -> MUST REFUSE to loosen automatically!
  const great = Array.from({ length: 50 }, (_, i) => ({
    id: `g-${i}`,
    source: "owner_confirmed",
    was_right: i > 0,
    initial_confidence: "high",
    reader_used: "gemini",
    set_age_bucket: "current_sv_plus",
    finish: "Holofoil",
    photo_quality: "good",
    undone_at: null,
  }));
  const calGood = computeConfidenceCalibration(great);
  const blocked = evaluateConfidencePolicy({ currentPolicy: tightened.policy, calibration: calGood, ownerApprovedLoosen: false });
  assert.equal(blocked.loosened, false);
  assert.equal(blocked.loosenBlocked, true);
  assert.equal(blocked.policy.forceAskOwner, true, "must NOT loosen without owner's yes");
  assert.equal(blocked.policy.pictureMatchMin, tightened.policy.pictureMatchMin);
  assert.ok(blocked.pendingLoosen);

  // Owner explicitly taps YES -> now loosening is allowed
  const approved = evaluateConfidencePolicy({ currentPolicy: tightened.policy, calibration: calGood, ownerApprovedLoosen: true });
  assert.equal(approved.loosened, true);
  assert.equal(approved.loosenBlocked, false);
  assert.equal(approved.policy.forceAskOwner, false);
  assert.equal(approved.policy.pictureMatchMin, 90);
});

// ---------------------------------------------------------------------------
// 9. Missing price day stays missing; 7/30/90d moves + jump flag + archive plan
// ---------------------------------------------------------------------------
test("9. missing price day stays missing, 7/30/90d moves and jumps work accurately", () => {
  // Observations on 2026-09-18 (90d ago), 2026-11-17 (30d ago), 2026-12-10 (7d ago), and 2026-12-17 (today).
  // 2026-12-11..2026-12-16 are MISSING and MUST stay null / missing: true.
  const history = analyzeCardPriceHistory([
    { snapshot_date: "2026-09-18", market_price: 8.0 },
    { snapshot_date: "2026-11-17", market_price: 10.0 },
    { snapshot_date: "2026-12-10", market_price: 10.0 },
    { snapshot_date: "2026-12-17", market_price: 14.0 },
  ], { asOfDate: "2026-12-17" });

  assert.equal(history.latestPrice, 14.0);
  assert.equal(history.movement.days7.missing, false);
  assert.equal(history.movement.days7.delta, 4.0);
  assert.equal(history.movement.days7.pct, 40.0);
  assert.equal(history.movement.days30.pct, 40.0);
  assert.equal(history.movement.days90.pct, 75.0);
  assert.equal(history.jumpFlag, true);
  assert.match(history.jumpReason, /\+40%/);

  // Verify missing day 2026-12-12 stayed strictly missing (marketPrice: null, missing: true)
  const dec12 = history.series.find((d) => d.date === "2026-12-12");
  assert.ok(dec12);
  assert.equal(dec12.missing, true);
  assert.equal(dec12.marketPrice, null);
  assert.ok(history.missingDays.includes("2026-12-12"));

  // When 7-day anchor is missing, days7 MUST report missing: true (never forward-fill!)
  const missing7 = analyzeCardPriceHistory([
    { snapshot_date: "2026-12-09", market_price: 10.0 },
    { snapshot_date: "2026-12-17", market_price: 12.0 },
  ], { asOfDate: "2026-12-17" });
  assert.equal(missing7.movement.days7.missing, true);
  assert.equal(missing7.movement.days7.fromPrice, null);
  assert.equal(missing7.movement.days7.pct, null);

  // Archive planner uses the approve-first setup command and parses local rows cleanly
  const plan = planTcgcsvArchiveDays({ dates: ["2026-12-10", "2026-12-11"], freeDiskBytes: 12 * 1024 ** 3 });
  assert.equal(plan.ok, true);
  assert.equal(plan.estimatedMB, 8);
  assert.match(plan.command, /card_brain_setup\.py --approve --skip-pictures --tcgcsv-days 2026-12-10,2026-12-11/);

  const parsed = parseArchiveDayRows(
    [{ productId: 42382, subTypeName: "Holofoil", marketPrice: 310.25, lowPrice: 290 }],
    { snapshotDate: "2026-12-10", trackedCards: [{ cardKey: "card-zard", productId: 42382, subTypeName: "Holofoil" }] }
  );
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].marketPrice, 310.25);
});

// ---------------------------------------------------------------------------
// 10. Buying rule suggestion needs >= 10 real sales and owner's yes
// ---------------------------------------------------------------------------
test("10. buying rule suggestion requires at least 10 real sales and changes nothing until owner taps yes", async () => {
  const mkSale = (i) => ({
    id: `sale-${i}`,
    card_key: `bulk-${i}`,
    card_title: `Common Card #${i}`,
    source: "owner_real_sale",
    offer_status: "sold",
    expected_sale_cents: 150, // $1.50 (under $2)
    actual_sold_cents: 105,   // 30% less than planned
    actual_fees_cents: 20,
    shipping_cents: 70,
    days_to_sell: 12,
    sold_at: `2026-12-${String(i + 1).padStart(2, "0")}T12:00:00Z`,
  });

  // 9 real sales -> NO suggestion allowed
  const nine = generateBuyingRuleSuggestions(Array.from({ length: 9 }, (_, i) => mkSale(i)), { bulkThresholdCents: 100 });
  assert.equal(nine.suggestions.length, 0);
  assert.ok(nine.waitingForMoreSales.some((w) => w.have === 9 && w.need === 10));

  // 14 real sales -> suggestion emitted with exact backing sales
  const fourteen = generateBuyingRuleSuggestions(Array.from({ length: 14 }, (_, i) => mkSale(i)), { bulkThresholdCents: 100 });
  const under2Sug = fourteen.suggestions.find((s) => s.ruleKey === "bulkThresholdCents");
  assert.ok(under2Sug);
  assert.match(under2Sug.summary, /under \$2 sold for 30% less than planned, 14 sales/i);
  assert.equal(under2Sug.saleCount, 14);
  assert.equal(under2Sug.evidenceSales.length, 14);

  // Nothing changes without owner's explicit yes
  const intelMem = {};
  const brainMem = {};
  const intelStore = createIntelStore({ userId: OWNER_A, memory: intelMem });
  const brainStore = createBrainStore({ userId: OWNER_A, memory: brainMem });
  await intelStore.saveRules({ rules: { bulkThresholdCents: 100 } });

  await assert.rejects(
    applyApprovedRuleSuggestion({ suggestion: under2Sug, approvedByOwner: false, intelStore, brainStore }),
    /tap Yes/i
  );
  assert.equal((await intelStore.getRules()).rules.bulkThresholdCents, 100);

  // After owner taps YES, rule updates
  const savedSug = (await brainStore.saveRuleSuggestion(under2Sug)).suggestion;
  const applied = await applyApprovedRuleSuggestion({ suggestion: savedSug, approvedByOwner: true, intelStore, brainStore });
  assert.equal(applied.ok, true);
  assert.equal((await intelStore.getRules()).rules.bulkThresholdCents, 200);
  assert.equal((await brainStore.listRuleSuggestions()).suggestions[0].status, "approved");

  // Real eBay sale matching reuses lib/ownSoldHistory.js matchOwnSales
  const matched = matchOffersToOwnEbaySales({
    offers: [{
      id: "offer-1",
      status: "bought",
      bought_at: "2026-12-01T00:00:00Z",
      items: [{ id: "i1", name: "Charizard ex", set: "Obsidian Flames", number: "125/197", trustedPriceCents: 500 }],
      private_snapshot: { cards: [{ id: "i1", trustedPriceCents: 500, offerTotalCents: 250 }] },
    }],
    ownSalesList: [{ title: "Charizard ex Obsidian Flames 125/197", price: 4.25, soldAt: "2026-12-06T00:00:00Z", itemId: "eb-123" }],
  });
  assert.equal(matched.length, 1);
  assert.equal(matched[0].actualSoldCents, 425);
  assert.equal(matched[0].daysToSell, 5);
  assert.equal(matched[0].source, "owner_real_sale");
});

// ---------------------------------------------------------------------------
// 11. Worse new version is refused & never tests on training cards
// ---------------------------------------------------------------------------
test("11. worse new version is refused on private holdout set and train/eval overlap is rejected", () => {
  const train = [{ id: "t-1", card_id: "card-train-1", photo_sha256: "sha-train-1", source: "owner_confirmed", split: "train" }];
  const evalSet = [
    { id: "e-1", card_id: "card-eval-1", photo_sha256: "sha-eval-1", source: "owner_confirmed", split: "eval", confirmed_snapshot: { name: "Pikachu", set: "Base Set", number: "58/102" } },
    { id: "e-2", card_id: "card-eval-2", photo_sha256: "sha-eval-2", source: "owner_confirmed", split: "eval", confirmed_snapshot: { name: "Charizard", set: "Base Set", number: "4/102" } },
    { id: "e-3", card_id: "card-eval-3", photo_sha256: "sha-eval-3", source: "owner_confirmed", split: "eval", confirmed_snapshot: { name: "Blastoise", set: "Base Set", number: "2/102" } },
  ];

  // Overlap MUST throw immediately
  assert.throws(
    () => assertDisjointTrainEval(train, [...evalSet, { id: "leak", card_id: "card-train-1", source: "owner_confirmed" }]),
    /Never test on the same cards it learned from/i
  );

  // Worse candidate accuracy -> refused, keeps baseline v1
  const worseAcc = evaluateVersionChange({
    baselineVersion: "v1",
    candidateVersion: "v2-bad",
    trainItems: train,
    evalSet,
    runBaseline: (item) => ({ ...item.confirmed_snapshot, confidence: "high" }), // 3/3
    runCandidate: (item) => (item.id === "e-1" ? { name: "Wrong", set: "Wrong", number: "0/0", confidence: "low" } : { ...item.confirmed_snapshot, confidence: "high" }), // 2/3
  });
  assert.equal(worseAcc.accepted, false);
  assert.equal(worseAcc.keptVersion, "v1");

  // Same accuracy, higher false-sure rate -> also refused!
  const worseFalseSure = evaluateVersionChange({
    baselineVersion: "v1",
    candidateVersion: "v2-overconfident",
    trainItems: train,
    evalSet,
    runBaseline: (item) => (item.id === "e-1" ? { name: "Wrong", confidence: "low" } : { ...item.confirmed_snapshot, confidence: "high" }),
    runCandidate: (item) => (item.id === "e-1" ? { name: "Wrong", confidence: "high" } : { ...item.confirmed_snapshot, confidence: "high" }),
  });
  assert.equal(worseFalseSure.accepted, false);
  assert.equal(worseFalseSure.keptVersion, "v1");

  // Better candidate -> accepted
  const better = evaluateVersionChange({
    baselineVersion: "v1",
    candidateVersion: "v2-good",
    trainItems: train,
    evalSet,
    runBaseline: (item) => (item.id === "e-1" ? { name: "Wrong", confidence: "low" } : { ...item.confirmed_snapshot, confidence: "high" }),
    runCandidate: (item) => ({ ...item.confirmed_snapshot, confidence: "high" }),
  });
  assert.equal(better.accepted, true);
  assert.equal(better.keptVersion, "v2-good");
});

// ---------------------------------------------------------------------------
// 12. Download refuses on low disk and resumes (verified via Python setup module)
// ---------------------------------------------------------------------------
test("12. Python setup refuses on low disk (<5 GB) and resumes cleanly", (t) => {
  if (!HAS_PYTHON_VISION) return t.skip("install requirements-card-brain.txt to run the optional OpenCV/Pillow suite");
  const res = spawnSync(PYTHON, ["-m", "unittest", "scripts/test_card_brain.py"], { encoding: "utf8" });
  assert.equal(res.status, 0, `Python tests failed:\n${res.stdout}\n${res.stderr}`);
});

// ---------------------------------------------------------------------------
// 13. Sold slot stays empty; nothing lists, posts, buys, or sets a price
// ---------------------------------------------------------------------------
test("13. sold prices slot stays empty and Card Brain never lists, posts, buys, or sets a price", () => {
  const priceCheck = analyzeCardPriceHistory([{ snapshot_date: "2026-12-17", market_price: 5.0 }]);
  assert.equal(priceCheck.soldSlot.status, "not_connected");
  assert.equal(priceCheck.soldSlot.reason, "Sold prices: not connected");

  const root = path.join(__dirname, "..");
  const files = [
    ...fs.readdirSync(path.join(root, "lib", "cardBrain")).map((f) => `lib/cardBrain/${f}`),
    ...fs.readdirSync(path.join(root, "pages", "api", "card-brain")).map((f) => `pages/api/card-brain/${f}`),
    "pages/api/empire/card-brain.js",
    "pages/card-scanner.js",
  ];
  for (const file of files) {
    const code = fs.readFileSync(path.join(root, file), "utf8");
    assert.doesNotMatch(
      code,
      /post-everything|list-this|socialMediaPosters|multiPlatformPoster|AddItem|ANTHROPIC_API_KEY|OPENAI_API_KEY/,
      `${file} must not list, post, or call paid AI`
    );
  }
});

// ---------------------------------------------------------------------------
// 14. Parts 7, 8, 9: New sets weekly check, Grade hint photo check, Empire read-only lessons
// ---------------------------------------------------------------------------
test("14. Part 7 new sets excludes phone game and shows download size for owner yes", async () => {
  assert.equal(shouldCheckNewSets(null), true);
  assert.equal(shouldCheckNewSets("2026-12-16T00:00:00Z", Date.parse("2026-12-17T00:00:00Z")), false);
  assert.equal(shouldCheckNewSets("2026-12-01T00:00:00Z", Date.parse("2026-12-17T00:00:00Z")), true);

  const fakeFetch = async (url) => ({
    ok: true,
    status: 200,
    json: async () => {
      if (url.endsWith("/series/tcgp")) return { sets: [{ id: "A1" }] };
      return [
        { id: "sv03", name: "Obsidian Flames", cardCount: { total: 230 } },
        { id: "sv09", name: "Journey Together", cardCount: { total: 190 } },
        { id: "A1", name: "Genetic Apex (Pocket)", cardCount: { total: 286 } },
      ];
    },
  });
  const check = await checkForNewSets({ knownSetIds: ["sv03"], fetchImpl: fakeFetch });
  assert.deepEqual(check.newSets.map((s) => s.id), ["sv09"]);
  assert.equal(check.newSets[0].approved, false);
  assert.ok(check.newSets[0].estimatedMB > 0);
  assert.match(check.approveCommand, /--approve.*--sets sv09/);
});

test("15. Part 8 grade hint never outputs a predicted grade or enters offer math", () => {
  const dirty = {
    ok: true,
    grade: "PSA 9",
    predictedGrade: 9,
    psaGrade: 9,
    centering: { measured: true, leftRight: "52/48", topBottom: "55/45" },
    blur: { sharpness: 120, flagged: false },
    glare: { fraction: 0.05, zones: ["top-right"], flagged: true },
    corners: { "top-left": { whiteningFraction: 0.08, flagged: true } },
    lookHere: [{ area: "top-left", kind: "corner_wear", label: "Look here: top-left corner", message: "Inspect closely", severity: "warn" }],
  };
  const clean = sanitizeGradeHint(dirty);
  assert.equal(clean.photoCheckOnly, true);
  assert.equal(clean.usedInOfferMath, false);
  assert.equal("grade" in clean, false);
  assert.equal("predictedGrade" in clean, false);
  assert.equal("psaGrade" in clean, false);
  assert.equal(clean.centering.leftRight, "52/48");
  assert.equal(clean.lookHere.length, 1);
});

test("16. Part 9 Empire card-brain report returns counts and plain lessons ONLY (no photos, no private prices)", () => {
  const report = buildEmpireCardBrainReport({
    corrections: [
      {
        id: "c1",
        source: "owner_confirmed",
        was_right: false,
        initial_confidence: "high",
        wrong_fields: ["set"],
        photo_fingerprint: [0.1, 0.2, 0.3],
        read_snapshot: { name: "Charizard", set: "Base Set", photoUrl: "https://private.example/card.jpg" },
        confirmed_snapshot: { name: "Charizard", set: "Base Set 2", price: "$508.00" },
        created_at: new Date().toISOString(),
      },
    ],
    suggestions: [
      {
        id: "s1",
        rule_key: "bulkThresholdCents",
        summary: "Cards under $2.00 sold for 30% less than planned, 14 sales",
        sale_count: 14,
        status: "approved",
        decided_at: new Date().toISOString(),
      },
    ],
    pictureStatus: { setup: false, cardCount: 0 },
  });

  assert.equal(report.ok, true);
  assert.equal(report.readOnly, true);
  assert.equal(report.counts.cardsChecked, 1);
  assert.equal(report.counts.approvedRuleLessons, 1);
  const json = JSON.stringify(report);
  assert.doesNotMatch(json, /private\.example|card\.jpg|\$508|\$2\.00|photo_fingerprint|data:image/i);

  // Verify the Empire API route enforces GET + X-Empire-Key
  const routeSrc = fs.readFileSync(path.join(__dirname, "..", "pages", "api", "empire", "card-brain.js"), "utf8");
  assert.match(routeSrc, /requireEmpireKey\(req, res\)/);
  assert.match(routeSrc, /req\.method !== "GET"/);
});

// ---------------------------------------------------------------------------
// Card Brain page status: ready vs not-ready with missing part in plain words
// ---------------------------------------------------------------------------

test("Card Brain report shows picture memory ready when setup is true", () => {
  const report = buildReportCard({
    corrections: [],
    pictureStatus: { setup: true, cardCount: 42, message: "ready" },
    resultSummary: null,
    suggestions: [],
    evalRuns: [],
  });
  assert.equal(report.pictureMemorySetup, true);
  assert.equal(report.pictureMemoryMessage, "ready");
  assert.equal(report.cardsKnown, 42);
  // Not in the "needs most" list when ready
  assert.ok(!report.needsMost.some((n) => n.includes("picture memory setup")));
});

test("Card Brain report shows not ready with missing part in plain words when setup is false", () => {
  const report = buildReportCard({
    corrections: [],
    pictureStatus: { setup: false, cardCount: 0, message: "Python is not installed" },
    resultSummary: null,
    suggestions: [],
    evalRuns: [],
  });
  assert.equal(report.pictureMemorySetup, false);
  assert.equal(report.pictureMemoryMessage, "picture memory not set up");
  assert.equal(report.cardsKnown, 0);
  // In the "needs most" list with plain words, no file paths or env values
  assert.ok(report.needsMost.some((n) => n.includes("picture memory setup")));
  const json = JSON.stringify(report);
  assert.doesNotMatch(json, /\/data\/|\/home\/|C:\\|PYTHON|TOKEN|SECRET|API_KEY/i, "no file paths or env values leaked");
});

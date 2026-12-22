"use strict";

// Part 2: CORRECTION MEMORY.
// Every time the owner confirms or fixes a card, remembers what was read, what was right,
// which part was wrong (name, number, set, version, finish, condition), the reader used,
// and the fingerprint of his photo.
//
// HARD RULES:
// - Real data only: ONLY owner-confirmed answers become memories/lessons. An AI guess NEVER does.
// - Next time a close photo or the same mistake shows up, returns a hint ("You fixed this one before").
// - Newer answers win.
// - Owner can see, undo (one wrong tap), or permanently delete any memory.
// - Holdout eval cards (split === "eval") are NEVER used for hinting/learning so eval stays clean.

const crypto = require("node:crypto");
const { normalizeName, normalizeNumber } = require("../cardValue/match");
const { cosineSimilarity } = require("./pictureMemory");

const WRONG_FIELD_TYPES = Object.freeze(["name", "number", "set", "version", "finish", "condition"]);
const PHOTO_MATCH_MIN_SIMILARITY = 0.88;

function cleanStr(v) {
  const s = v == null ? "" : String(v).trim();
  return s || null;
}

function extractVersionTokens(variant) {
  const norm = normalizeName(variant || "");
  const tags = [];
  if (/\b1st\s*edition\b/.test(norm)) tags.push("1st-edition");
  if (/\bshadowless\b/.test(norm)) tags.push("shadowless");
  if (/\bstamp/.test(norm)) tags.push("stamped");
  if (/\bpromo\b/.test(norm)) tags.push("promo");
  if (/\bmaster\s*ball\b/.test(norm)) tags.push("master-ball");
  if (/\bpoke\s*ball\b/.test(norm)) tags.push("poke-ball");
  return tags.sort().join("|");
}

function extractFinishToken(variant) {
  const norm = normalizeName(variant || "");
  if (!norm) return "";
  if (/\breverse\b/.test(norm)) return "reverse-holofoil";
  if (/\bholo\b|\bholofoil\b|\bfoil\b/.test(norm)) return "holofoil";
  if (/\bnormal\b|\bnon.?holo\b/.test(norm)) return "normal";
  return norm;
}

/**
 * Classifies finish label for calibration buckets.
 */
function classifyFinish(variant) {
  const norm = normalizeName(variant || "");
  if (!norm) return "Unknown";
  if (/\breverse\b/.test(norm)) return "Reverse Holofoil";
  if (/\b1st\s*edition\b/.test(norm)) return "1st Edition";
  if (/\bshadowless\b/.test(norm)) return "Shadowless";
  if (/\bholo\b|\bholofoil\b/.test(norm)) return "Holofoil";
  if (/\bnormal\b/.test(norm)) return "Normal";
  return "Other";
}

/**
 * Classifies Pokemon TCG set era for calibration buckets.
 */
function classifySetAge(setIdOrName) {
  const raw = String(setIdOrName || "").trim().toLowerCase();
  if (!raw) return "unknown";
  if (/^(base|jungle|fossil|gym|neo|ecard|lc|si1|wp)/.test(raw) || /\b(base set|jungle|fossil|team rocket|gym|neo |expedition|aquapolis|skyridge|legendary collection)\b/.test(raw)) {
    return "vintage_wotc";
  }
  if (/^(ex|dp|pl|hgss|bw|col|pop)/.test(raw) || /\b(diamond|pearl|platinum|heartgold|soulsilver|black\s*&\s*white|call of legends)\b/.test(raw)) {
    return "classic_ex_dp_bw";
  }
  if (/^(xy|sm|swsh|cel25|pgo|det|fut)/.test(raw) || /\b(sword\s*&\s*shield|sun\s*&\s*moon|celebrations|evolving skies|crown zenith|vivid voltage|shining fates)\b/.test(raw)) {
    return "modern_xy_sm_swsh";
  }
  if (/^(sv|me|30th)/.test(raw) || /\b(scarlet\s*&\s*violet|obsidian flames|paldea|151|paradox rift|temporal forces|twilight masquerade|shrouded fable|stellar crown|surging sparks|prismatic)\b/.test(raw)) {
    return "current_sv_plus";
  }
  return "unknown";
}

/**
 * Classifies photo quality from crop telemetry and flags.
 */
function classifyPhotoQuality(crop = {}, flags = []) {
  const codes = new Set((Array.isArray(flags) ? flags : []).map((f) => (typeof f === "string" ? f : f?.code)).filter(Boolean));
  if (codes.has("blurry") || (crop.sharpness != null && Number(crop.sharpness) < 25)) return "blurry";
  if (codes.has("small") || (crop.pixels_wide != null && Number(crop.pixels_wide) < 300)) return "small";
  if (codes.has("hand") || (crop.skin_fraction != null && Number(crop.skin_fraction) > 0.45)) return "hand";
  if (codes.has("glare") || crop.glareFlagged) return "glare";
  if (codes.has("box_crop") || crop.how === "reader_box") return "loose_crop";
  return "good";
}

/**
 * Computes which parts of the scanner's read were wrong compared to the owner's confirmed card.
 * Only emits values in WRONG_FIELD_TYPES: name, number, set, version, finish, condition.
 */
function computeWrongFields(readSnapshot = {}, confirmedSnapshot = {}) {
  const r = readSnapshot || {};
  const c = confirmedSnapshot || {};
  const wrong = [];

  const rName = normalizeName(r.name ?? r.player ?? "");
  const cName = normalizeName(c.name ?? c.player ?? "");
  if (cName && rName !== cName) wrong.push("name");

  const rNum = normalizeNumber(r.number ?? r.cardNumber ?? "");
  const cNum = normalizeNumber(c.number ?? c.cardNumber ?? "");
  if (cNum && rNum !== cNum) wrong.push("number");

  const rSet = normalizeName(r.set ?? "");
  const cSet = normalizeName(c.set ?? "");
  if (cSet && rSet !== cSet) wrong.push("set");

  const rVar = cleanStr(r.variant ?? r.version);
  const cVar = cleanStr(c.variant ?? c.version);
  const rFinish = cleanStr(r.finish) || extractFinishToken(rVar);
  const cFinish = cleanStr(c.finish) || extractFinishToken(cVar);
  const rVer = extractVersionTokens(rVar);
  const cVer = extractVersionTokens(cVar);

  if (cFinish && rFinish !== cFinish) wrong.push("finish");
  if (cVer !== rVer || (cVar && rVar && normalizeName(cVar) !== normalizeName(rVar) && !wrong.includes("finish"))) {
    wrong.push("version");
  }

  const rCond = normalizeName(r.condition ?? r.conditionNotes ?? "");
  const cCond = normalizeName(c.condition ?? c.conditionNotes ?? "");
  if (rCond && cCond && rCond !== cCond) wrong.push("condition");

  return [...new Set(wrong)].filter((f) => WRONG_FIELD_TYPES.includes(f));
}

function normalizeSnapshot(raw = {}) {
  return {
    name: cleanStr(raw.name ?? raw.player),
    number: cleanStr(raw.number ?? raw.cardNumber),
    set: cleanStr(raw.set),
    setId: cleanStr(raw.setId),
    variant: cleanStr(raw.variant ?? raw.version),
    finish: cleanStr(raw.finish) || (raw.variant ? classifyFinish(raw.variant) : null),
    condition: cleanStr(raw.condition ?? raw.conditionNotes),
    pickedId: cleanStr(raw.pickedId ?? raw.catalogId),
  };
}

/**
 * Deterministic 1-in-5 split into private holdout eval set when caller does not specify split.
 * Ensures the eval set is strictly disjoint from training/hinting corrections.
 */
function pickHoldoutSplit(seedKey) {
  const hash = crypto.createHash("sha256").update(String(seedKey || crypto.randomUUID())).digest();
  return hash[0] % 5 === 0 ? "eval" : "train";
}

/**
 * Records an owner-confirmed card check or fix into Correction Memory.
 * HARD RULE: Rejects anything that is not explicitly confirmed by the owner!
 * An AI guess or reader answer NEVER becomes a memory or lesson on its own.
 */
async function recordOwnerConfirmation({
  store,
  confirmedByOwner,
  source = "owner_confirmed",
  cardId = null,
  catalogId = null,
  readSnapshot = {},
  confirmedSnapshot = {},
  readerUsed = null,
  initialConfidence = null,
  crop = {},
  flags = [],
  photoFingerprint = null,
  photoSha256 = null,
  split = null,
  createdAt = null,
} = {}) {
  if (confirmedByOwner !== true || source !== "owner_confirmed") {
    throw new Error("AI answers or unconfirmed guesses can never become a Card Brain lesson. Owner confirmation is required.");
  }
  if (!store || typeof store.saveCorrection !== "function") {
    throw new Error("A Card Brain store is required.");
  }

  const read = normalizeSnapshot(readSnapshot);
  const confirmed = normalizeSnapshot(confirmedSnapshot);
  if (!confirmed.name && !confirmed.set && !confirmed.number) {
    throw new Error("Confirmed card details (name, set, or number) are required.");
  }

  const wrongFields = computeWrongFields(read, confirmed);
  const identityWrong = wrongFields.filter((f) => f !== "condition");
  const wasRight = identityWrong.length === 0 && Boolean(read.name && read.set && read.number);

  const chosenSplit = split === "eval" || split === "train"
    ? split
    : pickHoldoutSplit(cardId || photoSha256 || `${confirmed.name}:${confirmed.set}:${confirmed.number}:${createdAt || Date.now()}`);

  const entry = {
    cardId: cleanStr(cardId),
    catalogId: cleanStr(catalogId || confirmed.pickedId),
    source: "owner_confirmed",
    wasRight,
    readerUsed: cleanStr(readerUsed) || "unknown",
    initialConfidence: cleanStr(initialConfidence) || "unknown",
    setAgeBucket: classifySetAge(confirmed.setId || confirmed.set || read.setId || read.set),
    finish: classifyFinish(confirmed.variant || confirmed.finish || read.variant),
    photoQuality: classifyPhotoQuality(crop, flags),
    readSnapshot: read,
    confirmedSnapshot: confirmed,
    wrongFields,
    photoFingerprint: Array.isArray(photoFingerprint) && photoFingerprint.length ? photoFingerprint.map(Number) : null,
    photoSha256: cleanStr(photoSha256),
    split: chosenSplit,
    ...(createdAt ? { createdAt } : {}),
  };

  return store.saveCorrection(entry);
}

/**
 * Looks up whether the owner fixed a close photo or the same reader mistake before.
 * - Uses ONLY owner_confirmed, non-undone, non-eval memories.
 * - Newer answers ALWAYS win.
 * - Returns an advisory HINT only ("You fixed this one before"). Never auto-confirms.
 */
function findCorrectionHint({
  corrections = [],
  readSnapshot = {},
  readerUsed = null,
  photoFingerprint = null,
  photoSha256 = null,
  minSimilarity = PHOTO_MATCH_MIN_SIMILARITY,
} = {}) {
  const usable = (Array.isArray(corrections) ? corrections : [])
    .filter((row) => row && row.source === "owner_confirmed" && !row.undone_at && row.split !== "eval")
    .sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")));

  if (!usable.length) return null;

  const currentRead = normalizeSnapshot(readSnapshot);
  const curName = normalizeName(currentRead.name || "");
  const curNum = normalizeNumber(currentRead.number || "");
  const curPicked = cleanStr(currentRead.pickedId);

  // 1. Exact same photo hash — newest answer wins immediately
  if (photoSha256) {
    const exact = usable.find((row) => row.photo_sha256 && row.photo_sha256 === photoSha256);
    if (exact) {
      return {
        matchedCorrectionId: exact.id,
        message: "You fixed this one before",
        matchType: "exact_photo",
        similarity: 1.0,
        suggested: exact.confirmed_snapshot,
        wrongFields: exact.wrong_fields || [],
        previousRead: exact.read_snapshot,
        createdAt: exact.created_at,
        advisoryOnly: true,
      };
    }
  }

  // 2. Close photo fingerprint — newest answer above threshold wins (if tied/close, newest first)
  if (Array.isArray(photoFingerprint) && photoFingerprint.length) {
    const closePhotos = usable
      .filter((row) => Array.isArray(row.photo_fingerprint) && row.photo_fingerprint.length === photoFingerprint.length)
      .map((row) => ({ row, sim: cosineSimilarity(photoFingerprint, row.photo_fingerprint) }))
      .filter((x) => x.sim >= minSimilarity);
    // Already sorted newest-first; pick newest answer that matches closely
    if (closePhotos.length) {
      const winner = closePhotos[0];
      return {
        matchedCorrectionId: winner.row.id,
        message: "You fixed this one before",
        matchType: "close_photo",
        similarity: Math.round(winner.sim * 10000) / 10000,
        suggested: winner.row.confirmed_snapshot,
        wrongFields: winner.row.wrong_fields || [],
        previousRead: winner.row.read_snapshot,
        createdAt: winner.row.created_at,
        advisoryOnly: true,
      };
    }
  }

  // 3. Same mistake pattern (scanner read the same wrong name+number or pickedId before) — newest answer wins
  if ((curName && curNum) || curPicked) {
    for (const row of usable) {
      if (!Array.isArray(row.wrong_fields) || !row.wrong_fields.length) continue;
      const prev = row.read_snapshot || {};
      const prevName = normalizeName(prev.name || "");
      const prevNum = normalizeNumber(prev.number || "");
      const prevPicked = cleanStr(prev.pickedId);
      const samePrint = Boolean(curName && curNum && prevName === curName && prevNum === curNum);
      const samePicked = Boolean(curPicked && prevPicked && curPicked === prevPicked);
      const readerMatch = !readerUsed || !row.reader_used || row.reader_used === readerUsed;
      if ((samePrint || samePicked) && readerMatch) {
        return {
          matchedCorrectionId: row.id,
          message: "You fixed this one before",
          matchType: "same_mistake",
          similarity: null,
          suggested: row.confirmed_snapshot,
          wrongFields: row.wrong_fields,
          previousRead: row.read_snapshot,
          createdAt: row.created_at,
          advisoryOnly: true,
        };
      }
    }
  }

  return null;
}

/**
 * Helper to extract read/confirmed snapshots directly from a Card Vault card before & after reviewCard confirm.
 */
function snapshotsFromBatchCard(beforeCard, confirmedCard) {
  const beforeScan = beforeCard?.fields?.scan || {};
  const seen = beforeScan.evidence?.seen || {};
  const readSnapshot = {
    name: beforeScan.initialFields?.player ?? seen.name ?? beforeCard?.fields?.player ?? null,
    number: beforeScan.initialFields?.cardNumber ?? seen.number ?? beforeCard?.fields?.cardNumber ?? null,
    set: beforeScan.initialFields?.set ?? beforeCard?.fields?.set ?? null,
    variant: beforeScan.initialFields?.variant ?? beforeCard?.fields?.variant ?? null,
    pickedId: beforeScan.initialPickedId ?? beforeScan.pickedId ?? null,
    condition: beforeCard?.fields?.conditionNotes ?? null,
  };
  const confirmedSnapshot = {
    name: confirmedCard?.fields?.player ?? null,
    number: confirmedCard?.fields?.cardNumber ?? null,
    set: confirmedCard?.fields?.set ?? null,
    variant: confirmedCard?.fields?.variant ?? null,
    pickedId: confirmedCard?.fields?.scan?.pickedId ?? null,
    condition: confirmedCard?.fields?.conditionNotes ?? null,
  };
  return {
    readSnapshot,
    confirmedSnapshot,
    readerUsed: beforeScan.evidence?.reader || "unknown",
    initialConfidence: beforeScan.initialConfidence || beforeScan.confidence || "unknown",
    crop: beforeScan.crop || {},
    flags: beforeScan.flags || [],
  };
}

module.exports = {
  WRONG_FIELD_TYPES,
  PHOTO_MATCH_MIN_SIMILARITY,
  classifyFinish,
  classifySetAge,
  classifyPhotoQuality,
  computeWrongFields,
  normalizeSnapshot,
  pickHoldoutSplit,
  recordOwnerConfirmation,
  findCorrectionHint,
  snapshotsFromBatchCard,
};

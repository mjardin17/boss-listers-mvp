"use strict";

// Part 6: REPORT CARD & PRIVATE HOLDOUT EVALUATION.
// Keeps a private test set made ONLY of the owner's own confirmed photos.
// After any change to readers, rules, or fingerprints, runs the holdout test again and
// keeps the old way if the new one is worse. NEVER tests on the same cards it learned from.

const { computeConfidenceCalibration, MIN_CHECKED_CARDS } = require("./confidence");

const FIELD_LABELS = Object.freeze({
  name: "Card name",
  number: "Collector number",
  set: "Set name",
  version: "Edition / version (1st Ed, shadowless, stamp)",
  finish: "Finish (holo / reverse foil / normal)",
  condition: "Condition",
});

/**
 * Splits confirmed owner records cleanly into disjoint train and eval sets.
 * Never includes unconfirmed AI guesses or undone corrections.
 */
function splitTrainAndEval(corrections = []) {
  const active = (Array.isArray(corrections) ? corrections : []).filter(
    (r) => r && r.source === "owner_confirmed" && !r.undone_at
  );
  const train = active.filter((r) => r.split !== "eval");
  const evalSet = active.filter((r) => r.split === "eval");
  return { train, evalSet };
}

/**
 * Enforces strict separation between training cards and holdout test cards.
 * Throws immediately if any eval card ID or photo hash overlaps with the training set.
 */
function assertDisjointTrainEval(trainItems = [], evalItems = []) {
  const trainCardIds = new Set();
  const trainHashes = new Set();
  for (const item of trainItems) {
    const id = typeof item === "string" ? item : (item?.card_id ?? item?.cardId ?? item?.id);
    const sha = typeof item === "object" ? (item?.photo_sha256 ?? item?.photoSha256) : null;
    if (id) trainCardIds.add(String(id));
    if (sha) trainHashes.add(String(sha));
  }

  for (const ev of evalItems) {
    if (!ev || ev.source !== "owner_confirmed") {
      throw new Error("Holdout test set may only contain owner-confirmed photos.");
    }
    const evId = ev.card_id ?? ev.cardId ?? ev.id;
    const evSha = ev.photo_sha256 ?? ev.photoSha256;
    if (evId && trainCardIds.has(String(evId))) {
      throw new Error(`Holdout leakage refused: card ${evId} is in the training set. Never test on the same cards it learned from.`);
    }
    if (evSha && trainHashes.has(String(evSha))) {
      throw new Error("Holdout leakage refused: a test photo matches a training photo. Never test on the same cards it learned from.");
    }
  }
  return true;
}

function norm(v) {
  return String(v || "").trim().toLowerCase().replace(/\s+/g, " ");
}

function predictionMatchesTruth(pred = {}, truth = {}) {
  const check = (a, b) => !b || norm(a) === norm(b);
  return (
    check(pred.name ?? pred.player, truth.name ?? truth.player) &&
    check(pred.set, truth.set) &&
    check(pred.number ?? pred.cardNumber, truth.number ?? truth.cardNumber) &&
    check(pred.variant ?? pred.version, truth.variant ?? truth.version)
  );
}

function scoreEvaluator(evalSet, evaluateFn) {
  let exactRight = 0;
  let sureTotal = 0;
  let sureWrong = 0;
  const perCard = [];

  for (const item of evalSet) {
    const truth = item.confirmed_snapshot || item.confirmedSnapshot || {};
    const pred = evaluateFn(item) || {};
    const right = predictionMatchesTruth(pred, truth);
    if (right) exactRight += 1;
    if (pred.confidence === "high") {
      sureTotal += 1;
      if (!right) sureWrong += 1;
    }
    perCard.push({
      id: item.id || item.card_id || null,
      right,
      confidence: pred.confidence || "low",
      falseSure: pred.confidence === "high" && !right,
    });
  }

  const total = evalSet.length;
  const accuracy = total > 0 ? Math.round((exactRight / total) * 10000) / 10000 : 0;
  const falseSureRate = sureTotal > 0 ? Math.round((sureWrong / sureTotal) * 10000) / 10000 : 0;
  return { total, exactRight, accuracy, sureTotal, sureWrong, falseSureRate, perCard };
}

/**
 * Evaluates a candidate reader/rule/fingerprint change against the baseline on the owner's
 * private holdout eval set.
 * HARD RULES:
 * - Refuses if eval set overlaps with train set.
 * - Refuses if eval set is empty.
 * - Keeps the OLD version whenever the new version has lower accuracy OR higher false-sure rate!
 */
function evaluateVersionChange({
  baselineVersion = "v1",
  candidateVersion = "v2",
  evalSet = [],
  trainItems = [],
  runBaseline,
  runCandidate,
} = {}) {
  assertDisjointTrainEval(trainItems, evalSet);
  if (!evalSet.length) {
    return {
      accepted: false,
      baselineVersion,
      candidateVersion,
      keptVersion: baselineVersion,
      evalCount: 0,
      baselineAccuracy: null,
      candidateAccuracy: null,
      reason: "Kept old version: no private holdout confirmed photos exist yet to verify the change.",
      details: {},
    };
  }
  if (typeof runBaseline !== "function" || typeof runCandidate !== "function") {
    throw new Error("Both runBaseline and runCandidate evaluators are required.");
  }

  const baseScore = scoreEvaluator(evalSet, runBaseline);
  const candScore = scoreEvaluator(evalSet, runCandidate);

  const worseAccuracy = candScore.accuracy < baseScore.accuracy;
  const worseFalseSure = candScore.falseSureRate > baseScore.falseSureRate;
  const accepted = !worseAccuracy && !worseFalseSure;

  let reason;
  if (worseAccuracy) {
    reason = `Refused ${candidateVersion} and kept ${baselineVersion}: accuracy dropped from ${(baseScore.accuracy * 100).toFixed(1)}% (${baseScore.exactRight}/${baseScore.total}) to ${(candScore.accuracy * 100).toFixed(1)}% (${candScore.exactRight}/${candScore.total}).`;
  } else if (worseFalseSure) {
    reason = `Refused ${candidateVersion} and kept ${baselineVersion}: wrong "sure" answers increased from ${(baseScore.falseSureRate * 100).toFixed(1)}% to ${(candScore.falseSureRate * 100).toFixed(1)}%.`;
  } else {
    reason = `Accepted ${candidateVersion}: accuracy ${(candScore.accuracy * 100).toFixed(1)}% (${candScore.exactRight}/${candScore.total}) vs baseline ${(baseScore.accuracy * 100).toFixed(1)}% (${baseScore.exactRight}/${baseScore.total}).`;
  }

  return {
    accepted,
    baselineVersion,
    candidateVersion,
    keptVersion: accepted ? candidateVersion : baselineVersion,
    evalCount: evalSet.length,
    baselineAccuracy: baseScore.accuracy,
    candidateAccuracy: candScore.accuracy,
    reason,
    details: {
      baseline: { exactRight: baseScore.exactRight, total: baseScore.total, falseSureRate: baseScore.falseSureRate },
      candidate: { exactRight: candScore.exactRight, total: candScore.total, falseSureRate: candScore.falseSureRate },
    },
  };
}

function monthKey(iso) {
  const d = new Date(iso || "");
  if (Number.isNaN(d.getTime())) return null;
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

function previousMonthKey(now) {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

function monthSummary(rows, { minCards = MIN_CHECKED_CARDS } = {}) {
  const total = rows.length;
  const right = rows.filter((r) => Boolean(r.was_right)).length;
  const ratePct = total > 0 ? Math.round((right / total) * 1000) / 10 : null;
  return {
    right,
    total,
    ratePct,
    label: total < minCards ? "still learning" : `right ${right} of ${total} times`,
    exactLabel: total > 0 ? `right ${right} of ${total} times` : "no cards checked yet",
  };
}

/**
 * Builds the plain-English CARD BRAIN Report Card shown on /card-brain.
 */
function buildReportCard({
  corrections = [],
  pictureStatus = null,
  resultSummary = null,
  suggestions = [],
  evalRuns = [],
  now = new Date(),
} = {}) {
  const active = (Array.isArray(corrections) ? corrections : []).filter(
    (r) => r && r.source === "owner_confirmed" && !r.undone_at
  );
  const { train, evalSet } = splitTrainAndEval(active);
  const calibration = computeConfidenceCalibration(active);

  const curMonth = monthKey(now.toISOString());
  const prevMonth = previousMonthKey(now);
  const thisMonthRows = active.filter((r) => monthKey(r.created_at) === curMonth);
  const lastMonthRows = active.filter((r) => monthKey(r.created_at) === prevMonth);

  // Most common mistakes across all owner-confirmed fixes
  const mistakeCounts = new Map();
  for (const row of active) {
    for (const f of (Array.isArray(row.wrong_fields) ? row.wrong_fields : [])) {
      mistakeCounts.set(f, (mistakeCounts.get(f) || 0) + 1);
    }
  }
  const mostCommonMistakes = [...mistakeCounts.entries()]
    .map(([field, count]) => ({ field, label: FIELD_LABELS[field] || field, count }))
    .sort((a, b) => b.count - a.count || a.field.localeCompare(b.field));

  // What it learned this week (last 7 days), in plain words — strictly owner-confirmed facts & approved rules
  const weekAgoMs = now.getTime() - 7 * 86400000;
  const weekRows = active.filter((r) => Date.parse(r.created_at || "") >= weekAgoMs);
  const weekFixes = weekRows.filter((r) => Array.isArray(r.wrong_fields) && r.wrong_fields.length > 0);
  const learnedThisWeek = [];

  if (weekRows.length > 0) {
    const weekRight = weekRows.filter((r) => r.was_right).length;
    learnedThisWeek.push(`You checked ${weekRows.length} card${weekRows.length === 1 ? "" : "s"} this week (scanner was right ${weekRight} of ${weekRows.length} times).`);
  }
  if (weekFixes.length > 0) {
    const topFieldCounts = new Map();
    for (const r of weekFixes) {
      for (const f of r.wrong_fields) topFieldCounts.set(f, (topFieldCounts.get(f) || 0) + 1);
    }
    const top = [...topFieldCounts.entries()].sort((a, b) => b[1] - a[1])[0];
    if (top) {
      learnedThisWeek.push(`Saved ${weekFixes.length} correction${weekFixes.length === 1 ? "" : "s"} — most often fixing ${(FIELD_LABELS[top[0]] || top[0]).toLowerCase()} (${top[1]} time${top[1] === 1 ? "" : "s"}).`);
    }
  }
  const approvedRulesThisWeek = (Array.isArray(suggestions) ? suggestions : []).filter(
    (s) => s.status === "approved" && Date.parse(s.decided_at || "") >= weekAgoMs
  );
  for (const s of approvedRulesThisWeek) {
    learnedThisWeek.push(`You approved a buying rule update: ${s.summary}.`);
  }
  if (!learnedThisWeek.length) {
    learnedThisWeek.push("No new confirmed cards or approved lessons this week yet.");
  }

  // What it needs from him most (plain, actionable guidance)
  const needsMost = [];
  if (!pictureStatus?.setup) {
    needsMost.push("Approve picture memory setup when ready so offline artwork matching works even when free AI readers are busy.");
  }
  if (calibration.checkedCount < MIN_CHECKED_CARDS) {
    const remaining = MIN_CHECKED_CARDS - calibration.checkedCount;
    needsMost.push(`Confirm ${remaining} more scanned card${remaining === 1 ? "" : "s"} so honest confidence has at least ${MIN_CHECKED_CARDS} checks (currently ${calibration.checkedCount}).`);
  }
  // Weakest finish or photo quality bucket
  const weakFinish = (calibration.byFinish || []).find((b) => b.total >= 3 && b.rate != null && b.rate < 0.85);
  if (weakFinish) {
    needsMost.push(`Clearer photos of ${weakFinish.key} cards (right ${weakFinish.right} of ${weakFinish.total} times).`);
  }
  const weakPhoto = (calibration.byPhotoQuality || []).find((b) => b.key !== "good" && b.total >= 2 && b.rate != null && b.rate < 0.85);
  if (weakPhoto) {
    needsMost.push(`Better lighting/focus for ${weakPhoto.key} photos (right ${weakPhoto.right} of ${weakPhoto.total} times).`);
  }
  const pendingSuggestions = (Array.isArray(suggestions) ? suggestions : []).filter((s) => s.status === "pending");
  if (pendingSuggestions.length > 0) {
    needsMost.push(`Review ${pendingSuggestions.length} buying rule suggestion${pendingSuggestions.length === 1 ? "" : "s"} backed by your real eBay sales.`);
  }
  if (!needsMost.length) {
    needsMost.push("Keep confirming cards as you scan — Card Brain will alert you if accuracy slips or a buying rule needs tuning.");
  }

  return {
    cardsKnown: Number(pictureStatus?.cardCount || 0),
    pictureMemorySetup: Boolean(pictureStatus?.setup),
    pictureMemoryMessage: pictureStatus?.setup ? "ready" : "picture memory not set up",
    cardsCheckedByOwner: active.length,
    trainCount: train.length,
    evalHoldoutCount: evalSet.length,
    confidence: calibration,
    thisMonth: { month: curMonth, ...monthSummary(thisMonthRows) },
    lastMonth: { month: prevMonth, ...monthSummary(lastMonthRows) },
    mostCommonMistakes,
    learnedThisWeek,
    needsMost,
    latestEvalRun: Array.isArray(evalRuns) && evalRuns.length ? evalRuns[0] : null,
    realSalesCount: resultSummary?.realSalesCount ?? 0,
  };
}

module.exports = {
  FIELD_LABELS,
  splitTrainAndEval,
  assertDisjointTrainEval,
  evaluateVersionChange,
  buildReportCard,
};

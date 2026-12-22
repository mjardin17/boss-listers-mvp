"use strict";

// Part 3: HONEST CONFIDENCE.
// Works out how often "sure" (high confidence) was really right from the owner's confirmed cards,
// broken down by reader, set age, finish, and photo quality.
//
// HARD RULES:
// - Shows empirical accuracy as "right 47 of 50 times".
// - With under 30 checked cards says "still learning".
// - Counts ONLY owner_confirmed, non-undone records (never AI guesses).
// - If sure cards turn out wrong too often, tightens automatically (asks owner more often).
// - ONE-WAY RATCHET: May become stricter by itself, NEVER looser without owner's explicit yes.

const MIN_CHECKED_CARDS = 30;
const TARGET_SURE_ACCURACY = 0.92;
const STRICT_SURE_ACCURACY = 0.85;
const BUCKET_MIN_FOR_TIGHTEN = 10;
const BUCKET_TARGET_ACCURACY = 0.85;

const BASELINE_POLICY = Object.freeze({
  pictureMatchMin: 90,
  minSharpness: 25,
  minPixelsWide: 300,
  forceAskOwner: false,
  bucketOverrides: {},
});

function formatRateLabel(right, total, { minCards = MIN_CHECKED_CARDS } = {}) {
  if (total < minCards) return "still learning";
  return `right ${right} of ${total} times`;
}

function summarizeGroup(rows, { minCards = MIN_CHECKED_CARDS } = {}) {
  const total = rows.length;
  const right = rows.filter((r) => Boolean(r.was_right)).length;
  const wrong = total - right;
  const rate = total > 0 ? right / total : null;
  const ratePct = rate == null ? null : Math.round(rate * 1000) / 10;
  const calibrated = total >= minCards;
  return {
    right,
    wrong,
    total,
    rate,
    ratePct,
    calibrated,
    status: calibrated ? "calibrated" : "still_learning",
    label: formatRateLabel(right, total, { minCards }),
    exactLabel: `right ${right} of ${total} times`,
  };
}

function breakdownBy(rows, field, { minCards = MIN_CHECKED_CARDS } = {}) {
  const groups = new Map();
  for (const row of rows) {
    const key = String(row[field] || "unknown");
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  return [...groups.entries()]
    .map(([key, items]) => ({ key, ...summarizeGroup(items, { minCards }) }))
    .sort((a, b) => b.total - a.total || a.key.localeCompare(b.key));
}

/**
 * Computes honest confidence calibration strictly from owner-confirmed, non-undone checks.
 */
function computeConfidenceCalibration(corrections = [], { minCards = MIN_CHECKED_CARDS } = {}) {
  const confirmed = (Array.isArray(corrections) ? corrections : []).filter(
    (r) => r && r.source === "owner_confirmed" && !r.undone_at
  );
  const sureRows = confirmed.filter((r) => r.initial_confidence === "high");

  const overallChecked = summarizeGroup(confirmed, { minCards });
  const sure = summarizeGroup(sureRows, { minCards });

  // Under 30 checked cards overall OR under 30 sure cards => "still learning"
  const stillLearning = confirmed.length < minCards || sureRows.length < minCards;
  const headline = stillLearning
    ? "still learning"
    : `right ${sure.right} of ${sure.total} times`;

  return {
    checkedCount: confirmed.length,
    minCardsRequired: minCards,
    stillLearning,
    status: stillLearning ? "still_learning" : "calibrated",
    headline,
    overall: overallChecked,
    sure: {
      ...sure,
      status: stillLearning ? "still_learning" : "calibrated",
      label: headline,
    },
    byReader: breakdownBy(sureRows, "reader_used", { minCards }),
    bySetAge: breakdownBy(sureRows, "set_age_bucket", { minCards }),
    byFinish: breakdownBy(sureRows, "finish", { minCards }),
    byPhotoQuality: breakdownBy(sureRows, "photo_quality", { minCards }),
  };
}

function normalizePolicy(raw = null) {
  const p = raw && typeof raw === "object" ? raw : {};
  return {
    pictureMatchMin: Math.max(BASELINE_POLICY.pictureMatchMin, Number(p.pictureMatchMin) || BASELINE_POLICY.pictureMatchMin),
    minSharpness: Math.max(BASELINE_POLICY.minSharpness, Number(p.minSharpness) || BASELINE_POLICY.minSharpness),
    minPixelsWide: Math.max(BASELINE_POLICY.minPixelsWide, Number(p.minPixelsWide) || BASELINE_POLICY.minPixelsWide),
    forceAskOwner: Boolean(p.forceAskOwner),
    bucketOverrides: p.bucketOverrides && typeof p.bucketOverrides === "object" ? structuredClone(p.bucketOverrides) : {},
  };
}

function computeTargetPolicyFromCalibration(calibration) {
  const target = normalizePolicy(BASELINE_POLICY);
  if (!calibration) return target;

  // Global tightening only after >= 30 sure cards checked
  if (!calibration.stillLearning && calibration.sure.total >= MIN_CHECKED_CARDS && calibration.sure.rate != null) {
    if (calibration.sure.rate < STRICT_SURE_ACCURACY) {
      target.forceAskOwner = true;
      target.pictureMatchMin = 180;
      target.minSharpness = 45;
      target.minPixelsWide = 360;
    } else if (calibration.sure.rate < TARGET_SURE_ACCURACY) {
      target.pictureMatchMin = 140;
      target.minSharpness = 35;
      target.minPixelsWide = 330;
    }
  }

  // Per-bucket tightening when a specific reader, set age, finish, or photo quality misses too often
  const dims = [
    ["reader", calibration.byReader || []],
    ["setAge", calibration.bySetAge || []],
    ["finish", calibration.byFinish || []],
    ["photoQuality", calibration.byPhotoQuality || []],
  ];
  for (const [dim, list] of dims) {
    for (const bucket of list) {
      if (bucket.total >= BUCKET_MIN_FOR_TIGHTEN && bucket.rate != null && bucket.rate < BUCKET_TARGET_ACCURACY) {
        target.bucketOverrides[`${dim}:${bucket.key}`] = {
          forceAskOwner: true,
          pictureMatchMin: 160,
          reason: `${dim} "${bucket.key}" was right ${bucket.right} of ${bucket.total} times`,
        };
      }
    }
  }
  return target;
}

/**
 * Applies the one-way confidence ratchet:
 * - May become STRICTER automatically when sure cards turn out wrong too often.
 * - NEVER becomes LOOSER without `ownerApprovedLoosen === true`.
 */
function evaluateConfidencePolicy({
  currentPolicy = null,
  calibration,
  ownerApprovedLoosen = false,
} = {}) {
  const current = normalizePolicy(currentPolicy);
  const target = computeTargetPolicyFromCalibration(calibration);

  const next = normalizePolicy(current);
  let tightened = false;
  let loosened = false;
  let wantsLoosen = false;
  const tightenReasons = [];
  const loosenDiffs = [];

  for (const key of ["pictureMatchMin", "minSharpness", "minPixelsWide"]) {
    if (target[key] > current[key]) {
      next[key] = target[key];
      tightened = true;
      tightenReasons.push(`Raised ${key} from ${current[key]} to ${target[key]}.`);
    } else if (target[key] < current[key]) {
      wantsLoosen = true;
      loosenDiffs.push(`${key}: ${current[key]} -> ${target[key]}`);
      if (ownerApprovedLoosen === true) {
        next[key] = target[key];
        loosened = true;
      }
    }
  }

  if (target.forceAskOwner && !current.forceAskOwner) {
    next.forceAskOwner = true;
    tightened = true;
    tightenReasons.push("Switched high-confidence cards to ask you first until accuracy improves.");
  } else if (!target.forceAskOwner && current.forceAskOwner) {
    wantsLoosen = true;
    loosenDiffs.push("forceAskOwner: true -> false");
    if (ownerApprovedLoosen === true) {
      next.forceAskOwner = false;
      loosened = true;
    }
  }

  // Merge bucket overrides with one-way ratchet
  const allBucketKeys = new Set([
    ...Object.keys(current.bucketOverrides || {}),
    ...Object.keys(target.bucketOverrides || {}),
  ]);
  for (const bKey of allBucketKeys) {
    const curB = current.bucketOverrides[bKey];
    const tgtB = target.bucketOverrides[bKey];
    if (tgtB && !curB) {
      next.bucketOverrides[bKey] = structuredClone(tgtB);
      tightened = true;
      tightenReasons.push(`Tightened ${bKey}: ${tgtB.reason || "too many misses"}.`);
    } else if (tgtB && curB) {
      const nextPic = Math.max(curB.pictureMatchMin || 90, tgtB.pictureMatchMin || 90);
      const nextForce = Boolean(curB.forceAskOwner || tgtB.forceAskOwner);
      if (nextPic > (curB.pictureMatchMin || 90) || (nextForce && !curB.forceAskOwner)) tightened = true;
      next.bucketOverrides[bKey] = { ...curB, ...tgtB, pictureMatchMin: nextPic, forceAskOwner: nextForce };
    } else if (curB && !tgtB) {
      wantsLoosen = true;
      loosenDiffs.push(`Remove stricter rule on ${bKey}`);
      if (ownerApprovedLoosen === true) {
        delete next.bucketOverrides[bKey];
        loosened = true;
      }
    }
  }

  const loosenBlocked = wantsLoosen && ownerApprovedLoosen !== true;
  const pendingLoosen = loosenBlocked
    ? {
        proposedPolicy: target,
        changes: loosenDiffs,
        message: "Accuracy improved, so checks can be loosened — tap Yes to approve. Card Brain never loosens by itself.",
      }
    : null;

  return {
    policy: next,
    tightened,
    loosened,
    loosenBlocked,
    tightenReasons,
    pendingLoosen,
  };
}

/**
 * Resolves the strictest applicable policy for one card scan context (passed to assess.js).
 */
function policyForCard(policy, { reader = null, setAge = null, finish = null, photoQuality = null } = {}) {
  const base = normalizePolicy(policy);
  const out = {
    pictureMatchMin: base.pictureMatchMin,
    minSharpness: base.minSharpness,
    minPixelsWide: base.minPixelsWide,
    forceAskOwner: base.forceAskOwner,
  };
  const keys = [
    reader ? `reader:${reader}` : null,
    setAge ? `setAge:${setAge}` : null,
    finish ? `finish:${finish}` : null,
    photoQuality ? `photoQuality:${photoQuality}` : null,
  ].filter(Boolean);

  for (const key of keys) {
    const ov = base.bucketOverrides[key];
    if (!ov) continue;
    out.pictureMatchMin = Math.max(out.pictureMatchMin, Number(ov.pictureMatchMin) || 0);
    out.minSharpness = Math.max(out.minSharpness, Number(ov.minSharpness) || 0);
    out.minPixelsWide = Math.max(out.minPixelsWide, Number(ov.minPixelsWide) || 0);
    if (ov.forceAskOwner) out.forceAskOwner = true;
  }
  return out;
}

module.exports = {
  MIN_CHECKED_CARDS,
  TARGET_SURE_ACCURACY,
  STRICT_SURE_ACCURACY,
  BASELINE_POLICY,
  formatRateLabel,
  computeConfidenceCalibration,
  normalizePolicy,
  evaluateConfidencePolicy,
  policyForCard,
};

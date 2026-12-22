"use strict";

// Part 8: GRADE HINT — photo check ONLY.
// Measures centering and shows glare, blur, and visible corner wear as "look here" notes.
// HARD RULES:
// - NEVER gives a predicted grade (no PSA/BGS/CGC number or letter grade).
// - NEVER used in Buy Offer math.

const { analyzeGradeHint } = require("./pictureMemory");

const FORBIDDEN_GRADE_KEYS = new Set([
  "grade",
  "predictedGrade",
  "estimatedGrade",
  "psaGrade",
  "bgsGrade",
  "cgcGrade",
  "numericGrade",
  "conditionGrade",
  "gradeScore",
]);

function sanitizeGradeHint(raw) {
  if (!raw || typeof raw !== "object") {
    return {
      ok: false,
      photoCheckOnly: true,
      usedInOfferMath: false,
      notice: "Photo check only: shows centering and where to look closely. Never predicts a grade and never changes offer math.",
      centering: { measured: false, leftRight: null, topBottom: null },
      blur: { sharpness: null, flagged: false },
      glare: { fraction: null, zones: [], flagged: false },
      corners: {},
      lookHere: [],
    };
  }
  const clean = {
    ok: Boolean(raw.ok),
    photoCheckOnly: true,
    usedInOfferMath: false,
    notice: "Photo check only: shows centering and where to look closely. Never predicts a grade and never changes offer math.",
    centering: {
      measured: Boolean(raw.centering?.measured),
      leftRight: raw.centering?.leftRight || null,
      topBottom: raw.centering?.topBottom || null,
      leftPct: raw.centering?.leftPct ?? null,
      rightPct: raw.centering?.rightPct ?? null,
      topPct: raw.centering?.topPct ?? null,
      bottomPct: raw.centering?.bottomPct ?? null,
    },
    blur: {
      sharpness: raw.blur?.sharpness ?? null,
      flagged: Boolean(raw.blur?.flagged),
    },
    glare: {
      fraction: raw.glare?.fraction ?? null,
      zones: Array.isArray(raw.glare?.zones) ? [...raw.glare.zones] : [],
      flagged: Boolean(raw.glare?.flagged),
    },
    corners: raw.corners && typeof raw.corners === "object" ? structuredClone(raw.corners) : {},
    lookHere: Array.isArray(raw.lookHere)
      ? raw.lookHere.map((item) => ({
          area: String(item.area || "card"),
          kind: String(item.kind || "check"),
          label: String(item.label || "Look here"),
          message: String(item.message || "Inspect this area closely in hand."),
          severity: item.severity === "warn" ? "warn" : "info",
        }))
      : [],
  };
  for (const forbidden of FORBIDDEN_GRADE_KEYS) {
    delete clean[forbidden];
  }
  return clean;
}

async function checkCardPhotoGradeHint(imageBytes) {
  const raw = await analyzeGradeHint(imageBytes);
  return sanitizeGradeHint(raw);
}

module.exports = {
  FORBIDDEN_GRADE_KEYS,
  sanitizeGradeHint,
  checkCardPhotoGradeHint,
};

"use strict";

// Part 9: LESSONS FOR EMPIRE.
// Read-only report of confirmed Card Brain lessons through the existing Empire contract routes.
//
// HARD PRIVACY RULES:
// - Counts and plain-language confirmed lessons ONLY.
// - NO photos, NO image paths/URLs, NO fingerprints, NO private prices (no paid/offer/sold dollar figures).
// - Only owner-confirmed checks and owner-approved rule lessons are ever included.

const { buildReportCard } = require("./reportCard");

function scrubPrivateText(text) {
  return String(text || "")
    .replace(/\$\s*\d[\d,]*(?:\.\d{1,2})?/g, "[redacted amount]")
    .replace(/https?:\/\/\S+/gi, "[redacted link]")
    .replace(/\b[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}\b/g, "[redacted]")
    .replace(/\bdata:image\/[a-z0-9+.-]+;base64,[A-Za-z0-9+/=]+/gi, "[redacted]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 240);
}

/**
 * Builds the sanitized read-only Empire report: counts and plain confirmed lessons only.
 */
function buildEmpireCardBrainReport({
  corrections = [],
  suggestions = [],
  evalRuns = [],
  pictureStatus = null,
  now = new Date(),
} = {}) {
  const confirmed = (Array.isArray(corrections) ? corrections : []).filter(
    (r) => r && r.source === "owner_confirmed" && !r.undone_at
  );
  const approvedRules = (Array.isArray(suggestions) ? suggestions : []).filter(
    (s) => s && s.status === "approved" && Number(s.sale_count ?? s.saleCount) >= 10
  );

  const report = buildReportCard({
    corrections: confirmed,
    pictureStatus,
    suggestions: approvedRules,
    evalRuns,
    now,
  });

  const plainLessons = [];

  // 1. Plain weekly lessons from confirmed checks (no dollar amounts, no photos)
  for (const line of report.learnedThisWeek) {
    const clean = scrubPrivateText(line);
    if (clean) plainLessons.push({ kind: "confirmed_check", text: clean });
  }

  // 2. Top recurring mistake pattern in plain words
  if (report.mostCommonMistakes.length > 0) {
    const top = report.mostCommonMistakes[0];
    plainLessons.push({
      kind: "mistake_pattern",
      text: scrubPrivateText(`Most common scanner fix: ${top.label} (${top.count} confirmed fix${top.count === 1 ? "" : "es"}).`),
    });
  }

  // 3. Approved rule lessons (scrubbing any private dollar amounts, keeping percent & sale counts)
  for (const rule of approvedRules.slice(0, 10)) {
    plainLessons.push({
      kind: "approved_rule",
      text: scrubPrivateText(rule.summary || `Approved ${rule.rule_key} adjustment from ${rule.sale_count} sales.`),
      saleCount: Number(rule.sale_count ?? rule.saleCount),
    });
  }

  return {
    ok: true,
    readOnly: true,
    module: "card-brain",
    generatedAt: now.toISOString(),
    counts: {
      cardsKnown: report.cardsKnown,
      pictureMemorySetup: report.pictureMemorySetup,
      cardsChecked: report.cardsCheckedByOwner,
      thisMonthRight: report.thisMonth.right,
      thisMonthTotal: report.thisMonth.total,
      lastMonthRight: report.lastMonth.right,
      lastMonthTotal: report.lastMonth.total,
      confirmedFixes: confirmed.filter((r) => Array.isArray(r.wrong_fields) && r.wrong_fields.length > 0).length,
      approvedRuleLessons: approvedRules.length,
      holdoutEvalRuns: Array.isArray(evalRuns) ? evalRuns.length : 0,
    },
    confidence: {
      status: report.confidence.status,
      label: report.confidence.headline,
    },
    commonMistakes: report.mostCommonMistakes.map((m) => ({ field: m.field, label: m.label, count: m.count })),
    plainLessons,
    needsMost: report.needsMost.map(scrubPrivateText),
  };
}

module.exports = {
  scrubPrivateText,
  buildEmpireCardBrainReport,
};

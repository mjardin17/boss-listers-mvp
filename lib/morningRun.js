"use strict";
const { applyMorningRunLessons } = require("./morningRunLessons");

const STEP_ORDER = [
  "inventory_sync",
  "profit_leaks",
  "sourcing_finder",
  "relist_price_drop",
  "cross_post",
  "new_listing_content",
  "buyer_replies",
  "postorder_watch",
  "shipping_saver",
  "bundle_offers",
  "offer_responder",
  "repeat_buyers",
  "connection_keeper",
  "ads",
  "card_value",
  "ebay_finances",
  "true_profit",
  "weekly_profit",
  "morning_message",
];

function uniqueActions(actions) {
  return [...new Map(actions.map((action) => [`${action.type}:${action.source}`, action])).values()];
}

function lessonDetail(detail, actions) {
  if (!actions.length) return detail;
  const notes = actions
    .map((action) => `${action.type === "skip_source" ? "skip" : "prefer"} ${action.source}`)
    .join(", ");
  return [detail, `Applied Morning Run lesson fix: ${notes}.`].filter(Boolean).join(" ");
}

/** Run each step in order, applying recent step-scoped lesson fixes before each attempt. */
async function runMorningRun({
  steps,
  saveLesson = async () => {},
  loadLessons = async () => [],
  lessons,
  now = () => new Date(),
  retryDelay = async () => {},
  runId,
} = {}) {
  const startedAt = now().toISOString();
  const report = {
    id: runId || `morning-${startedAt}`,
    startedAt,
    completedAt: null,
    steps: [],
    approvals: [],
    // Time-critical warnings (no scan, deadlines) a step returns ride into the
    // report so the morning list can show them at the top.
    warnings: [],
    lessonApplications: [],
    summary: null,
  };
  for (const id of STEP_ORDER) {
    const execute = steps && steps[id];
    if (typeof execute !== "function") {
      report.steps.push({ id, status: "skipped", attempts: 0, detail: "Step is not configured." });
      continue;
    }
    let result;
    let error;
    let applied = [];
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      const attemptAt = now();
      let currentLessons = Array.isArray(lessons) ? lessons : [];
      let lessonReadError = false;
      try {
        if (!Array.isArray(lessons) && typeof loadLessons === "function")
          currentLessons = await loadLessons();
      } catch {
        lessonReadError = true;
      }
      const plan = applyMorningRunLessons(id, currentLessons, attemptAt);
      applied = uniqueActions([...applied, ...plan.actions]);
      for (const action of plan.actions) {
        if (
          !report.lessonApplications.some(
            (entry) => entry.step === id && entry.type === action.type && entry.source === action.source,
          )
        ) {
          report.lessonApplications.push({
            step: id,
            type: action.type,
            source: action.source,
            appliedAt: attemptAt.toISOString(),
          });
        }
      }
      try {
        result = await execute({
          runId: report.id,
          now: attemptAt,
          lessons: plan.relevant,
          appliedLessons: plan.actions,
          skipSources: plan.skipSources,
          preferredSources: plan.preferredSources,
          lessonReadError,
        });
        if (result?.status === "failed") throw new Error(result.detail || `${id} reported failure`);
        error = null;
        const stepResult = {
          ...(result || {}),
          detail: lessonDetail(result?.detail, applied),
          ...(applied.length ? { appliedLessons: applied } : {}),
          ...(lessonReadError ? { lessonReadError: true } : {}),
          id,
          status: result?.status || "done",
          attempts: attempt,
        };
        report.steps.push(stepResult);
        if (result?.morningMessage !== undefined) report.morningMessage = result.morningMessage;
        if (Array.isArray(result?.approvals))
          report.approvals.push(...result.approvals.map((item) => ({ ...item, step: id })));
        if (Array.isArray(result?.warnings))
          report.warnings.push(...result.warnings.map((item) => ({ ...item, step: id })));
        break;
      } catch (cause) {
        error = cause;
        if (attempt === 1) await retryDelay(id);
      }
    }
    if (error) {
      const detail = String(error?.message || error).slice(0, 240);
      report.steps.push({
        id,
        status: "failed",
        attempts: 2,
        detail: lessonDetail(detail, applied),
        ...(applied.length ? { appliedLessons: applied } : {}),
      });
      try {
        await saveLesson({ kind: "note", text: `Morning Run ${id} failed twice: ${detail}` });
      } catch {
        /* lesson storage must never stop the run */
      }
    }
  }
  report.completedAt = now().toISOString();
  report.summary = {
    done: report.steps.filter((step) => step.status === "done").length,
    failed: report.steps.filter((step) => step.status === "failed").length,
    needsYou: report.approvals.length,
  };
  return report;
}

const RUN_HOUR = 6;

/**
 * May today's run start in this local hour ("00" to "23")? Normally only at 6. A catch-up, asked for by the PC's own
 * scheduler when it was off at 6, may start any time later the same day. One run per day is enforced by the report row.
 */
function isRunTime(hour, catchUp = false) {
  const now = hour === "" || hour == null ? NaN : Number(hour);
  return catchUp ? now >= RUN_HOUR : now === RUN_HOUR;
}

module.exports = { STEP_ORDER, isRunTime, runMorningRun };

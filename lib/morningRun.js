"use strict";

const STEP_ORDER = ["inventory_sync", "relist_price_drop", "cross_post", "new_listing_content", "buyer_replies", "repeat_buyers", "sourcing_finder", "connection_keeper", "morning_message"];

/** Run each morning task in order. A failed task is retried exactly once; final failures never abort later tasks. */
async function runMorningRun({ steps, saveLesson = async () => {}, now = () => new Date(), retryDelay = async () => {}, runId } = {}) {
  const startedAt = now().toISOString();
  const report = { id: runId || `morning-${startedAt}`, startedAt, completedAt: null, steps: [], approvals: [], summary: null };
  for (const id of STEP_ORDER) {
    const execute = steps && steps[id];
    if (typeof execute !== "function") {
      report.steps.push({ id, status: "skipped", attempts: 0, detail: "Step is not configured." });
      continue;
    }
    let result;
    let error;
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        result = await execute({ runId: report.id, now: now() });
        if (result?.status === "failed") throw new Error(result.detail || `${id} reported failure`);
        error = null;
        report.steps.push({ id, status: result?.status || "done", attempts: attempt, ...(result || {}) });
        if (result?.morningMessage !== undefined) report.morningMessage = result.morningMessage;
        if (Array.isArray(result?.approvals)) report.approvals.push(...result.approvals.map((item) => ({ ...item, step: id })));
        break;
      } catch (cause) {
        error = cause;
        if (attempt === 1) await retryDelay(id);
      }
    }
    if (error) {
      const detail = String(error?.message || error).slice(0, 240);
      report.steps.push({ id, status: "failed", attempts: 2, detail });
      try { await saveLesson({ kind: "note", text: `Morning Run ${id} failed twice: ${detail}` }); } catch { /* lesson storage must never stop the run */ }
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

module.exports = { STEP_ORDER, runMorningRun };

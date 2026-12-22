"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { STEP_ORDER, runMorningRun } = require("../lib/morningRun");

test("runs all scheduled job slots in the required order and combines approvals", async () => {
  const called = [];
  const steps = Object.fromEntries(STEP_ORDER.map((id) => [id, async () => {
    called.push(id);
    return { detail: `${id} fixture`, ...(id === "cross_post" ? { approvals: [{ type: "post_listing", sku: "fixture-sku", summary: "Approval fixture" }] } : {}) };
  }]));
  const report = await runMorningRun({ steps, now: () => new Date("2026-12-12T11:00:00.000Z") });
  assert.deepEqual(called, STEP_ORDER);
  assert.equal(report.steps.length, STEP_ORDER.length);
  assert.deepEqual(report.approvals, [{ type: "post_listing", sku: "fixture-sku", summary: "Approval fixture", step: "cross_post" }]);
  assert.deepEqual(report.summary, { done: STEP_ORDER.length, failed: 0, needsYou: 1 });
  assert.ok(STEP_ORDER.indexOf("shipping_saver") < STEP_ORDER.indexOf("bundle_offers"));
  assert.ok(STEP_ORDER.indexOf("bundle_offers") < STEP_ORDER.indexOf("repeat_buyers"));
});

test("retries a failed step once, saves a lesson on final failure, and continues", async () => {
  const called = [];
  const lessons = [];
  const steps = Object.fromEntries(STEP_ORDER.map((id) => [id, async () => {
    called.push(id);
    if (id === "relist_price_drop") throw new Error("fixture downstream unavailable");
    return { detail: "ok" };
  }]));
  const report = await runMorningRun({ steps, saveLesson: async (lesson) => lessons.push(lesson), retryDelay: async () => {} });
  assert.equal(called.filter((id) => id === "relist_price_drop").length, 2);
  assert.equal(called.at(-1), "morning_message");
  assert.equal(report.steps.find((step) => step.id === "relist_price_drop").status, "failed");
  assert.equal(report.steps.find((step) => step.id === "relist_price_drop").attempts, 2);
  assert.equal(lessons.length, 1);
  assert.match(lessons[0].text, /failed twice/);
  assert.equal(report.summary.failed, 1);
});

test("a lesson-storage failure cannot break the run; unconfigured steps are clearly skipped", async () => {
  const report = await runMorningRun({
    steps: { inventory_sync: async () => { throw new Error("fixture failure"); }, morning_message: async () => ({ morningMessage: { orders: 2 } }) },
    saveLesson: async () => { throw new Error("fixture storage failure"); },
    retryDelay: async () => {},
  });
  assert.equal(report.steps.find((step) => step.id === "inventory_sync").attempts, 2);
  assert.equal(report.steps.find((step) => step.id === "relist_price_drop").status, "skipped");
  assert.deepEqual(report.morningMessage, { orders: 2 });
  assert.equal(report.summary.failed, 1);
});

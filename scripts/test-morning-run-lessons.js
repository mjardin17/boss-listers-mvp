"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { applyMorningRunLessons, recentLessonsForStep } = require("../lib/morningRunLessons");
const { runMorningRun } = require("../lib/morningRun");

const now = new Date("2026-12-12T06:00:00.000Z");
const recentFix = {
  kind: "playbook",
  text: "Morning Run sourcing_finder fix: skip source Walmart; use fallback SearXNG.",
  at: "2026-12-11T05:00:00.000Z",
};

test("recent lesson lookup is step-specific and ignores stale or future lessons", () => {
  const lessons = [
    recentFix,
    { kind: "playbook", text: "Morning Run cross_post fix: skip source Walmart", at: "2026-12-11T05:00:00.000Z" },
    { kind: "playbook", text: "Morning Run sourcing_finder fix: skip source Amazon", at: "2026-10-01T05:00:00.000Z" },
    { kind: "playbook", text: "Morning Run sourcing_finder fix: skip source Amazon", at: "2026-12-13T05:00:00.000Z" },
  ];
  assert.deepEqual(recentLessonsForStep("sourcing_finder", lessons, now), [recentFix]);
  assert.deepEqual(recentLessonsForStep("cross_post", lessons, now).map((lesson) => lesson.text), [lessons[1].text]);
});

test("explicit source lesson becomes an executable skip and fallback preference", () => {
  const plan = applyMorningRunLessons("sourcing_finder", [recentFix], now);
  assert.deepEqual(plan.skipSources, ["Walmart"]);
  assert.deepEqual(plan.preferredSources, ["SearXNG"]);
  assert.deepEqual(plan.actions.map((action) => action.type), ["skip_source", "prefer_source"]);
  assert.deepEqual(applyMorningRunLessons("cross_post", [recentFix], now).actions, []);
});

test("Morning Run applies lessons before the step and records the fix in its report", async () => {
  let received;
  const report = await runMorningRun({
    steps: { sourcing_finder: async (context) => { received = context; return { detail: "Sources checked." }; } },
    lessons: [recentFix],
    now: () => now,
  });
  assert.deepEqual(received.skipSources, ["Walmart"]);
  assert.deepEqual(received.preferredSources, ["SearXNG"]);
  assert.equal(report.lessonApplications.length, 2);
  const step = report.steps.find((entry) => entry.id === "sourcing_finder");
  assert.equal(step.appliedLessons.length, 2);
  assert.match(step.detail, /Applied Morning Run lesson fix: skip Walmart, prefer SearXNG/);
});

test("the cron loads Buddy's saved lessons and the sourcing step consumes the fixes", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const cron = fs.readFileSync(path.join(__dirname, "../pages/api/cron/morning-run.ts"), "utf8");
  assert.match(cron, /from "\.\.\/\.\.\/\.\.\/lib\/buddy\/lessons"/);
  assert.match(cron, /loadLessons:\s*async\s*\(\)\s*=>\s*loadLessons\(\)/);
  assert.match(cron, /skipSources/);
  assert.match(cron, /preferredSources/);
});

test("Morning Run reloads lessons immediately before each retry", async () => {
  let reads = 0;
  let calls = 0;
  await runMorningRun({
    steps: { sourcing_finder: async (context) => {
      calls++;
      if (calls === 1) throw new Error("fixture first attempt fails");
      assert.deepEqual(context.skipSources, ["Walmart"]);
      return { detail: "Recovered with the saved source fix." };
    } },
    loadLessons: async () => { reads++; return reads === 1 ? [] : [recentFix]; },
    retryDelay: async () => {},
    now: () => now,
  });
  assert.equal(reads, 2);
  assert.equal(calls, 2);
});

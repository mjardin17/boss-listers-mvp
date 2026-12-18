// One plan list for Boss Listers: the free trial first, then the paid plans.
// The Setup Guide and the trial screen must read it, its keys must match the
// database, it must hold no prices, and Sourcing Session's plans stay separate.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { BOSS_PLANS, TRIAL_PLAN, PAID_PLANS, planChoices } = require("../lib/trial/plans");
const policy = require("../lib/trial/trialPolicy");

const ROOT = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

test("the list starts with the free trial, then the paid plans in order", () => {
  assert.deepEqual(BOSS_PLANS.map((p) => p.key), ["trial", "starter", "pro", "enterprise"]);
  assert.equal(TRIAL_PLAN.key, "trial");
  assert.equal(TRIAL_PLAN.metered, true);
  assert.deepEqual(PAID_PLANS.map((p) => p.key), ["starter", "pro", "enterprise"]);
  assert.ok(PAID_PLANS.every((p) => p.metered === false), "paid plans are not metered");
});

test("plan keys match the tenants.plan check constraint in the database", () => {
  const sql = read("supabase/migrations/0007_multi_tenant.sql");
  const m = sql.match(/plan\s+text[^\n]*check \(plan in \(([^)]*)\)\)/);
  assert.ok(m, "tenants.plan check constraint found");
  const dbKeys = m[1].split(",").map((s) => s.trim().replace(/'/g, "")).sort();
  assert.deepEqual([...BOSS_PLANS.map((p) => p.key)].sort(), dbKeys);
});

test("the list carries no prices and no made-up feature claims", () => {
  const text = JSON.stringify(BOSS_PLANS);
  assert.ok(!/[$€£¥]|\bper month\b|\/mo\b|\d+\.\d\d/i.test(text), "no prices in the plan list");
});

test("the trial policy reads its metered and unmetered plans from the same list", () => {
  assert.deepEqual(policy.METERED_PLANS, ["trial"]);
  assert.deepEqual(policy.UNMETERED_PLANS, ["starter", "pro", "enterprise"]);
  const status = policy.evaluateTrial({ limit: 10, used: 0, plan: "pro" });
  assert.equal(status.metered, false);
  assert.equal(policy.evaluateTrial({ limit: 10, used: 0, plan: "mystery" }).metered, true, "unknown plans stay metered");
});

test("the trial's upgrade choices are built from the paid plans", () => {
  assert.deepEqual(planChoices().map((c) => c.id), ["plan_starter", "plan_pro", "plan_enterprise", "view_only", "ask_owner"]);
  assert.deepEqual(policy.PLAN_CHOICES, planChoices());
});

test("both screens that show plans read the same list", () => {
  assert.match(read("pages/api/setup/status.js"), /PLAN_CHOICES.*require\(|require\(.*trialPolicy/s);
  assert.match(read("pages/api/setup/status.js"), /plans: PLAN_CHOICES/);
  assert.match(read("pages/api/trial/status.js"), /plans: PLAN_CHOICES/);
  assert.match(read("lib/trial/trialPolicy.js"), /require\("\.\/plans"\)/);
});

test("Sourcing Session keeps its own plan keys and does not use the Boss Listers list", () => {
  const sourcing = read("app/saas/monetization.ts");
  assert.match(sourcing, /export const SUBSCRIPTION_READY_CONFIG/);
  assert.match(sourcing, /free:\s*\{/);
  assert.match(sourcing, /team:\s*\{/);
  assert.doesNotMatch(sourcing, /lib\/trial/);
});

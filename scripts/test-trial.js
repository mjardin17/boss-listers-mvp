// Free trial: the owner's limit (5-10, default 10), the counter, the warning
// before the last action, and the 402 once it runs out. Uses an in-memory
// store, so no database is needed.
const test = require("node:test");
const assert = require("node:assert/strict");
const policy = require("../lib/trial/trialPolicy");
const gate = require("../lib/trial/trialGate");

function memoryStore({ plan = "trial", actions = [] } = {}) {
  const rows = actions.map((kind) => ({ kind }));
  return {
    rows,
    async getTenantPlan() {
      return plan;
    },
    async countActions() {
      return rows.length;
    },
    async insertAction(_env, row) {
      rows.push({ kind: row.kind, tenantId: row.tenantId, userId: row.userId, ref: row.ref });
      return row;
    },
  };
}

function fakeRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
}

const session = { userId: "user-1", tenantId: "tenant-1" };

test("resolveTrialLimit: default 10, clamps 5..10, ignores junk", () => {
  assert.equal(policy.resolveTrialLimit(undefined), 10);
  assert.equal(policy.resolveTrialLimit(""), 10);
  assert.equal(policy.resolveTrialLimit("lots"), 10);
  assert.equal(policy.resolveTrialLimit("7"), 7);
  assert.equal(policy.resolveTrialLimit(" 5 "), 5);
  assert.equal(policy.resolveTrialLimit("3"), 5);
  assert.equal(policy.resolveTrialLimit("50"), 10);
});

test("evaluateTrial: counts down, warns on the last action, and ends at zero", () => {
  const fresh = policy.evaluateTrial({ limit: 10, used: 0 });
  assert.equal(fresh.remaining, 10);
  assert.equal(fresh.lastAction, false);
  assert.equal(fresh.exhausted, false);

  const nearEnd = policy.evaluateTrial({ limit: 10, used: 9 });
  assert.equal(nearEnd.remaining, 1);
  assert.equal(nearEnd.lastAction, true, "one left must warn before the last one is used");
  assert.equal(nearEnd.exhausted, false);

  const done = policy.evaluateTrial({ limit: 10, used: 10 });
  assert.equal(done.remaining, 0);
  assert.equal(done.exhausted, true);

  const over = policy.evaluateTrial({ limit: 10, used: 12 });
  assert.equal(over.remaining, 0, "never negative");
});

test("evaluateTrial: paid plans and the owner's workspace are not metered", () => {
  for (const plan of ["starter", "pro", "enterprise"]) {
    const s = policy.evaluateTrial({ limit: 5, used: 99, plan });
    assert.equal(s.metered, false);
    assert.equal(s.exhausted, false);
    assert.equal(s.remaining, null);
  }
  const owner = policy.evaluateTrial({ limit: 5, used: 99, plan: "trial", exempt: true });
  assert.equal(owner.metered, false);
});

test("evaluateTrial: a missing or unknown plan is metered (fails closed)", () => {
  assert.equal(policy.evaluateTrial({ limit: 5, used: 5, plan: null }).exhausted, true);
  assert.equal(policy.evaluateTrial({ limit: 5, used: 5, plan: "mystery" }).exhausted, true);
});

test("trialMessage: says what is left, warns, and explains the pause plainly", () => {
  assert.match(policy.trialMessage(policy.evaluateTrial({ limit: 10, used: 3 })), /7 of 10 free actions left/);
  assert.match(policy.trialMessage(policy.evaluateTrial({ limit: 10, used: 9 })), /last free action/i);
  const out = policy.trialMessage(policy.evaluateTrial({ limit: 10, used: 10 }));
  assert.match(out, /used all your free actions/i);
  assert.match(out, /listings, inventory and orders are still here/i);
  assert.equal(policy.trialMessage(policy.evaluateTrial({ limit: 10, used: 0, plan: "pro" })), "");
});

test("PLAN_CHOICES: each paid plan, then view-only and ask-owner; no prices; owner's data never hidden", () => {
  assert.deepEqual(policy.PLAN_CHOICES.map((p) => p.id), ["plan_starter", "plan_pro", "plan_enterprise", "view_only", "ask_owner"]);
  const text = JSON.stringify(policy.PLAN_CHOICES);
  assert.ok(!/[$€£]|\bper month\b/i.test(text), "no prices in the plan copy");
  assert.match(text, /stay on your data|still see|still here|read/i);
});

test("getTrialStatus reads FREE_TRIAL_ACTIONS and the tenant's plan", async () => {
  const store = memoryStore({ actions: ["draft", "draft", "sync"] });
  const status = await gate.getTrialStatus(session, { env: { FREE_TRIAL_ACTIONS: "5" }, store });
  assert.equal(status.limit, 5);
  assert.equal(status.used, 3);
  assert.equal(status.remaining, 2);
  assert.equal(status.plan, "trial");
});

test("defaults to 10 actions when the owner has not set FREE_TRIAL_ACTIONS", async () => {
  const status = await gate.getTrialStatus(session, { env: {}, store: memoryStore() });
  assert.equal(status.limit, 10);
  assert.equal(status.remaining, 10);
});

test("the platform owner's own workspace is exempt", async () => {
  const store = memoryStore({ actions: Array(10).fill("draft") });
  const status = await gate.getTrialStatus(
    { userId: "u", tenantId: "OWNER-T" },
    { env: { PLATFORM_OWNER_TENANT_ID: "owner-t", FREE_TRIAL_ACTIONS: "5" }, store },
  );
  assert.equal(status.metered, false);
  assert.equal(status.exhausted, false);
});

test("a full run: 5-action trial warns on the 5th, blocks the 6th with plan choices", async () => {
  const env = { FREE_TRIAL_ACTIONS: "5" };
  const store = memoryStore();
  const deps = { env, store };
  for (let i = 1; i <= 4; i += 1) {
    await gate.assertTrialAvailable(session, "draft", deps);
    await gate.recordTrialAction(session, "draft", `SKU-${i}`, deps);
  }
  const before5th = await gate.getTrialStatus(session, deps);
  assert.equal(before5th.remaining, 1);
  assert.equal(before5th.lastAction, true);

  await gate.assertTrialAvailable(session, "publish", deps);
  await gate.recordTrialAction(session, "publish", "SKU-5", deps);
  assert.equal(store.rows.length, 5);
  assert.equal(store.rows[4].kind, "publish");
  assert.equal(store.rows[4].tenantId, "tenant-1");
  assert.equal(store.rows[4].userId, "user-1");

  await assert.rejects(
    () => gate.assertTrialAvailable(session, "sync", deps),
    (err) => err instanceof gate.TrialExhaustedError && err.statusCode === 402 && err.trial.exhausted === true,
  );
  assert.equal(store.rows.length, 5, "a blocked action is not recorded");
});

test("gateTrialAction sends a 402 with the plan choices, and nothing when allowed", async () => {
  const deps = { env: { FREE_TRIAL_ACTIONS: "5" }, store: memoryStore({ actions: Array(5).fill("draft") }) };
  const res = fakeRes();
  const allowed = await gate.gateTrialAction(session, res, "draft", { env: {}, store: memoryStore() });
  assert.ok(allowed && allowed.remaining === 10);
  assert.equal(res.body, null);

  const blocked = await gate.gateTrialAction(session, res, "draft", deps);
  assert.equal(blocked, null);
  assert.equal(res.statusCode, 402);
  assert.equal(res.body.ok, false);
  assert.equal(res.body.trial.exhausted, true);
  assert.equal(res.body.plans.length, policy.PLAN_CHOICES.length);
});

test("unknown action kinds are rejected, not silently counted", async () => {
  await assert.rejects(() => gate.assertTrialAvailable(session, "delete", { env: {}, store: memoryStore() }), /Unknown trial action kind/);
  await assert.rejects(() => gate.recordTrialAction(session, "delete", "x", { env: {}, store: memoryStore() }), /Unknown trial action kind/);
});

test("ACTION_KINDS are exactly draft, publish, sync", () => {
  assert.deepEqual([...policy.ACTION_KINDS].sort(), ["draft", "publish", "sync"]);
});

test("the owner's posting never touches the trial table, so it works before the table exists", async () => {
  const broken = {
    countActions: async () => { throw new Error("relation customer_actions does not exist"); },
    insertAction: async () => { throw new Error("relation customer_actions does not exist"); },
    getTenantPlan: async () => { throw new Error("should not be read for the owner"); },
  };
  const deps = { env: { PLATFORM_OWNER_TENANT_ID: "owner-t" }, store: broken };
  const owner = { userId: "u", tenantId: "owner-t" };
  const status = await gate.assertTrialAvailable(owner, "publish", deps);
  assert.equal(status.metered, false);
  const after = await gate.recordTrialAction(owner, "publish", "SKU-1", deps);
  assert.equal(after.exhausted, false);
});

test("the exhausted-trial copy says automatic stock sync keeps running", () => {
  const out = policy.trialMessage(policy.evaluateTrial({ limit: 10, used: 10 }));
  assert.match(out, /Automatic stock sync keeps running/);
  assert.doesNotMatch(out, /Automatic sync is paused/i);
});

// lib/trial/trialGate.js
// The one place routes ask "may this customer run another free action?".
//
//   const gate = await gateTrialAction(session, res, "draft");
//   if (!gate) return;                       // 402 already sent
//   ... do the real job ...
//   const trial = await recordTrialAction(session, "draft", sku);
//
// The check happens BEFORE the job, the record happens AFTER it succeeds. A
// failed publish or sync therefore costs the customer nothing. Two requests
// racing at the last action can both pass the check; that overshoot is at
// most one or two actions and is accepted for this MVP.

const { ACTION_KINDS, PLAN_CHOICES, evaluateTrial, resolveTrialLimit, trialMessage } = require("./trialPolicy");
const defaultStore = require("./trialStore");

class TrialExhaustedError extends Error {
  constructor(trial) {
    super(trialMessage(trial));
    this.name = "TrialExhaustedError";
    this.statusCode = 402;
    this.trial = trial;
  }
}

function resolveDeps(deps = {}) {
  return { env: deps.env || process.env, store: deps.store || defaultStore };
}

function assertKind(kind) {
  if (!ACTION_KINDS.includes(kind)) {
    throw new Error(`Unknown trial action kind: ${kind}`);
  }
}

function isOwnerTenant(env, tenantId) {
  const ownerTenant = env.PLATFORM_OWNER_TENANT_ID;
  if (!ownerTenant || !tenantId) return false;
  return String(tenantId).toLowerCase() === String(ownerTenant).trim().toLowerCase();
}

/** Current trial state for the session's tenant. Read-only. */
async function getTrialStatus(session, deps) {
  const { env, store } = resolveDeps(deps);
  const exempt = isOwnerTenant(env, session.tenantId);
  const [plan, used] = await Promise.all([
    exempt ? Promise.resolve(null) : store.getTenantPlan(env, session.tenantId),
    // The owner is never on a trial, so the owner's posting never depends on the trial table.
    exempt ? Promise.resolve(0) : store.countActions(env, session.tenantId),
  ]);
  const status = evaluateTrial({
    limit: resolveTrialLimit(env.FREE_TRIAL_ACTIONS),
    used,
    plan,
    exempt,
  });
  return { ...status, message: trialMessage(status) };
}

/** Throws TrialExhaustedError when the next action would exceed the trial. */
async function assertTrialAvailable(session, kind, deps) {
  assertKind(kind);
  const status = await getTrialStatus(session, deps);
  if (status.exhausted) throw new TrialExhaustedError(status);
  return status;
}

/** Records one completed job and returns the trial state after it. */
async function recordTrialAction(session, kind, ref, deps) {
  assertKind(kind);
  const { store, env } = resolveDeps(deps);
  if (isOwnerTenant(env, session.tenantId)) return getTrialStatus(session, deps);
  await store.insertAction(env, {
    tenantId: session.tenantId,
    userId: session.userId,
    kind,
    ref,
  });
  return getTrialStatus(session, deps);
}

/**
 * Route helper. Returns the trial status when the action may run, or sends a
 * 402 with the plan choices and returns null when the trial is used up.
 */
async function gateTrialAction(session, res, kind, deps) {
  try {
    return await assertTrialAvailable(session, kind, deps);
  } catch (err) {
    if (err instanceof TrialExhaustedError) {
      sendTrialExhausted(res, err);
      return null;
    }
    throw err;
  }
}

function sendTrialExhausted(res, err) {
  res.status(402).json({
    ok: false,
    error: err.message,
    trial: err.trial,
    plans: PLAN_CHOICES,
  });
}

module.exports = {
  TrialExhaustedError,
  getTrialStatus,
  assertTrialAvailable,
  recordTrialAction,
  gateTrialAction,
  sendTrialExhausted,
};

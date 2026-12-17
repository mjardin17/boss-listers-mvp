// lib/trial/trialPolicy.js
// Pure rules for the free trial. No I/O here, so it is cheap to test.
//
// An "action" is a real job Boss Listers does for the customer:
//   draft   - a listing made from a photo (saved as a draft)
//   publish - a listing sent live after the customer approved it
//   sync    - a stock sync run against a connected site
// Reading data (listings, inventory, orders) is never an action.
//
// Owner setting: FREE_TRIAL_ACTIONS (env, server side). Whole number from 5
// to 10. Missing or unreadable values fall back to 10. Out-of-range values
// are clamped into 5..10.

const TRIAL_DEFAULT_ACTIONS = 10;
const TRIAL_MIN_ACTIONS = 5;
const TRIAL_MAX_ACTIONS = 10;

const ACTION_KINDS = Object.freeze(["draft", "publish", "sync"]);

// Plans that are metered. "trial" is the default for every new tenant (see
// the tenants.plan default). An unknown or missing plan is treated as trial,
// so a failed plan lookup can never give someone unlimited free actions.
const METERED_PLANS = Object.freeze(["trial"]);
// Paid plans from the tenants.plan check constraint are unlimited.
const UNMETERED_PLANS = Object.freeze(["starter", "pro", "enterprise"]);

function resolveTrialLimit(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === "") return TRIAL_DEFAULT_ACTIONS;
  const parsed = Number.parseInt(String(raw).trim(), 10);
  if (!Number.isFinite(parsed)) return TRIAL_DEFAULT_ACTIONS;
  return Math.min(TRIAL_MAX_ACTIONS, Math.max(TRIAL_MIN_ACTIONS, parsed));
}

function isMeteredPlan(plan) {
  if (plan && UNMETERED_PLANS.includes(plan)) return false;
  return true; // "trial", unknown, or missing
}

/**
 * @param {{limit: number, used: number, plan?: string | null, exempt?: boolean}} input
 *   exempt is for the platform owner's own workspace (not metered).
 */
function evaluateTrial({ limit, used, plan = "trial", exempt = false }) {
  const safeLimit = resolveTrialLimit(limit);
  const safeUsed = Math.max(0, Number.parseInt(used, 10) || 0);
  const metered = !exempt && isMeteredPlan(plan);
  const remaining = metered ? Math.max(0, safeLimit - safeUsed) : null;
  return {
    plan: plan || "trial",
    metered,
    limit: metered ? safeLimit : null,
    used: safeUsed,
    remaining,
    // Warn before the last free action, and quietly note when two are left.
    lastAction: metered && remaining === 1,
    lowBalance: metered && remaining !== null && remaining <= 2,
    exhausted: metered && remaining === 0,
  };
}

// Plain-words choices shown when the trial runs out. No prices here: pricing
// lives with billing, and this copy must not go stale when prices change.
const PLAN_CHOICES = Object.freeze([
  {
    id: "upgrade",
    label: "Upgrade to a paid plan",
    detail: "Keep listing, publishing and syncing with no trial limit. Your data stays exactly as it is.",
  },
  {
    id: "view_only",
    label: "Stay on the free trial, view only",
    detail: "You can still see and review everything you already made, and read your orders. New listings, publishes and syncs wait until you upgrade.",
  },
  {
    id: "ask_owner",
    label: "Ask the owner for a bigger free trial",
    detail: "The owner of this Boss Listers install decides how many free actions a new account gets.",
  },
]);

function trialMessage(status) {
  if (!status || !status.metered) return "";
  if (status.exhausted) {
    return "You've used all your free actions. Your listings, inventory and orders are still here and you can read them. New listings, publishes and syncs are paused until you choose a plan below.";
  }
  if (status.lastAction) {
    return "This is your last free action. After it, new listings, publishes and syncs pause until you choose a plan.";
  }
  if (status.lowBalance) {
    return `Only ${status.remaining} free actions left on your trial.`;
  }
  return `${status.remaining} of ${status.limit} free actions left.`;
}

module.exports = {
  TRIAL_DEFAULT_ACTIONS,
  TRIAL_MIN_ACTIONS,
  TRIAL_MAX_ACTIONS,
  ACTION_KINDS,
  PLAN_CHOICES,
  resolveTrialLimit,
  evaluateTrial,
  trialMessage,
};

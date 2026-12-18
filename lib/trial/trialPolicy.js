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

const { BOSS_PLANS, planChoices } = require("./plans");

const ACTION_KINDS = Object.freeze(["draft", "publish", "sync"]);

// Read from the one plan list (lib/trial/plans.js). "trial" is the default for
// every new tenant. An unknown or missing plan is treated as metered, so a
// failed plan lookup can never give someone unlimited free actions.
const METERED_PLANS = Object.freeze(BOSS_PLANS.filter((p) => p.metered).map((p) => p.key));
const UNMETERED_PLANS = Object.freeze(BOSS_PLANS.filter((p) => !p.metered).map((p) => p.key));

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

// Plain-words choices shown when the trial runs out. Built from the plan list,
// so the guide and the trial screen always show the same plans. No prices.
const PLAN_CHOICES = planChoices();

function trialMessage(status) {
  if (!status || !status.metered) return "";
  if (status.exhausted) {
    return "You've used all your free actions. Your listings, inventory and orders are still here and you can read them. New listings, publishes and manual syncs are paused until you choose a plan below. Automatic stock sync keeps running.";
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
  METERED_PLANS,
  UNMETERED_PLANS,
  TRIAL_DEFAULT_ACTIONS,
  TRIAL_MIN_ACTIONS,
  TRIAL_MAX_ACTIONS,
  ACTION_KINDS,
  PLAN_CHOICES,
  resolveTrialLimit,
  evaluateTrial,
  trialMessage,
};

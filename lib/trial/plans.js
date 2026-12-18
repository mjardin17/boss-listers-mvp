// lib/trial/plans.js
// The one plan list for Boss Listers: the free trial first, then the paid plans.
// The Setup Guide, the trial banner and the trial/status routes all read it
// from here, so they cannot disagree.
//
// Keys must match the tenants.plan check constraint (migration 0007). Prices
// are deliberately absent: billing is not connected in this app yet, and a
// made-up price would be fake data. Sourcing Session (app/saas/monetization.ts)
// has its own separate plan keys and is not part of this list.

const BOSS_PLANS = Object.freeze([
  {
    key: "trial",
    label: "Free trial",
    kind: "trial",
    metered: true,
    detail: "Free actions to try Boss Listers. The owner sets how many (5 to 10).",
  },
  {
    key: "starter",
    label: "Starter",
    kind: "paid",
    metered: false,
    detail: "No trial limit on listing, publishing or syncing.",
  },
  {
    key: "pro",
    label: "Pro",
    kind: "paid",
    metered: false,
    detail: "No trial limit on listing, publishing or syncing.",
  },
  {
    key: "enterprise",
    label: "Enterprise",
    kind: "paid",
    metered: false,
    detail: "No trial limit on listing, publishing or syncing. Ask the owner about setup.",
  },
]);

const TRIAL_PLAN = BOSS_PLANS.find((p) => p.kind === "trial");
const PAID_PLANS = Object.freeze(BOSS_PLANS.filter((p) => p.kind === "paid"));

/**
 * Plain-words choices shown when the trial runs out: each paid plan, then
 * staying on the trial in view-only mode, then asking the owner. No prices.
 */
function planChoices() {
  return Object.freeze([
    ...PAID_PLANS.map((p) => ({ id: `plan_${p.key}`, label: `Choose ${p.label}`, detail: p.detail })),
    {
      id: "view_only",
      label: "Stay on the free trial, view only",
      detail:
        "You can still see and review everything you already made, and read your orders. New listings, publishes and syncs wait until you upgrade.",
    },
    {
      id: "ask_owner",
      label: "Ask the owner for a bigger free trial",
      detail: "The owner of this Boss Listers install decides how many free actions a new account gets.",
    },
  ]);
}

module.exports = { BOSS_PLANS, TRIAL_PLAN, PAID_PLANS, planChoices };

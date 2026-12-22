// GET /api/card-brain/credits — SoldComps monthly credit budget for Card Brain.
//
// Reports the real free balance from GET /v1/usage (costs no credits),
// falls back to local credit tracking when the API key is not configured,
// and derives how many graded lookups remain (~21 credits each at limit=1).
// At 90% of the monthly budget the screen shows a plain stop message and no
// further lookups are spent automatically.
//
// No secrets are ever returned to the browser.

"use strict";

const { requireSession } = require("../../../lib/requireSession");
const { enforceTenantRateLimit } = require("../../../lib/rateLimit");
const { creditStatus, usageStatus } = require("../../../lib/intake/soldComps");

const COST_PER_LOOKUP = 21; // 20 per search + 1 sale returned (limit=1)
const STOP_PCT = 90;

export default async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireSession(req, res);
  if (!session) return undefined;
  if (!enforceTenantRateLimit(session, res, "card-brain-credits", { max: 30 })) return undefined;

  res.setHeader("Cache-Control", "private, no-store, max-age=0");

  try {
    const local = creditStatus();
    let usage;
    try {
      usage = await usageStatus(); // GET /v1/usage — free, no credits spent
    } catch {
      usage = { ok: false };
    }

    const source = usage.ok ? "soldcomps-usage" : "local";
    const used = usage.ok ? usage.used : local.used;
    const limit = usage.ok ? usage.limit : local.limit;
    const remaining = usage.ok ? usage.remaining : local.remaining;
    const pctUsed = usage.ok ? usage.pctUsed : local.pctUsed;
    const lookupsLeft = Math.max(0, Math.floor(remaining / COST_PER_LOOKUP));
    const atStop = pctUsed >= STOP_PCT;

    return res.status(200).json({
      ok: true,
      source,
      used,
      limit,
      remaining,
      pctUsed,
      costPerLookup: COST_PER_LOOKUP,
      lookupsLeft,
      atStop,
      stopMessage: atStop
        ? `Monthly credit stop: ${pctUsed}% of the ${limit} SoldComps credits are used. No more graded lookups will be spent automatically this cycle; the budget resets at the start of next month.`
        : null,
      local: atStop || !usage.ok ? local : null,
    });
  } catch (err) {
    console.error("[card-brain/credits]", err?.message);
    return res.status(500).json({ ok: false, error: "Could not load the credit budget right now." });
  }
}

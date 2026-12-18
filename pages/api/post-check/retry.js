// POST /api/post-check/retry  { sku, store, confirm: "PUBLISH_LIVE" }
// One-tap repost for one store. Only runs when the owner confirms, the store is
// missing or failed, and a fresh check confirms the listing is not already there.

const { requireSession } = require("../../../lib/requireSession");
const { enforceTenantRateLimit } = require("../../../lib/rateLimit");
const { retryStore, PostCheckError } = require("../../../lib/postChecker/service");
const { buildDeps } = require("../../../lib/postChecker/wiring");
const { TrialExhaustedError, sendTrialExhausted } = require("../../../lib/trial/trialGate");

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireSession(req, res);
  if (!session) return;
  if (session.role !== "owner") return res.status(403).json({ ok: false, error: "Only the workspace owner can approve a live repost." });
  if (!enforceTenantRateLimit(session, res, "post-check-retry", { max: 10 })) return;

  const body = req.body || {};
  const sku = typeof body.sku === "string" ? body.sku.trim().slice(0, 100) : "";
  const store = typeof body.store === "string" ? body.store.trim() : "";
  if (!sku || !store) {
    return res.status(400).json({ ok: false, error: "sku and store are required." });
  }

  try {
    const row = await retryStore({ session, sku, storeId: store, confirm: body.confirm }, buildDeps());
    return res.status(200).json({ ok: true, ...row });
  } catch (err) {
    if (err instanceof TrialExhaustedError) return sendTrialExhausted(res, err);
    if (err instanceof PostCheckError) {
      return res.status(err.statusCode).json({ ok: false, error: err.message, state: err.state || null });
    }
    console.error("[api/post-check/retry]", err.message);
    return res.status(500).json({ ok: false, error: "The repost could not run. Nothing was confirmed; check the store before trying again." });
  }
}

// POST /api/post-everything
// Backend of the /upload page ("photo -> every marketplace"). Without
// confirmLive="PUBLISH_LIVE" nothing is posted: every marketplace is
// dry-run and reported as "skipped". With confirmLive (sent only after the
// seller confirms in the page) each marketplace is attempted for real and
// reported from what it actually returned. The shared core lives in
// lib/postEverything.js and is also used by the Buddy confirm-card flow.

const { requireSession } = require("../../lib/requireSession");
const { enforceTenantRateLimit } = require("../../lib/rateLimit");
const { runPostEverything, MAX_MARKETPLACES, LIVE_CONFIRM } = require("../../lib/postEverything");
const { PLAN_CHOICES } = require("../../lib/trial/trialPolicy");
const { TrialExhaustedError } = require("../../lib/trial/trialGate");

export const config = { api: { bodyParser: { sizeLimit: "12mb" } } };

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ success: false, error: "Method not allowed" });
  }
  const session = await requireSession(req, res);
  if (!session) return;
  if (!enforceTenantRateLimit(session, res, "post-everything", { max: 10 })) return;

  const { productInfo, marketplaces, photo, confirmLive } = req.body || {};
  if (!productInfo || !productInfo.title || !Array.isArray(marketplaces) || marketplaces.length === 0 || marketplaces.length > MAX_MARKETPLACES) {
    return res.status(400).json({ success: false, error: "productInfo (with a title) and a list of marketplaces are required." });
  }

  try {
    const out = await runPostEverything({
      session,
      productInfo,
      marketplaces,
      photo,
      live: confirmLive === LIVE_CONFIRM,
    });
    return res.status(out.status).json(out.json);
  } catch (err) {
    if (err instanceof TrialExhaustedError) {
      return res.status(402).json({ ok: false, error: err.message, trial: err.trial, plans: PLAN_CHOICES });
    }
    const status = err.statusCode && err.statusCode < 500 ? err.statusCode : 500;
    return res.status(status).json({ success: false, error: err.statusCode && err.statusCode < 500 ? err.message : "Posting failed. Please try again." });
  }
}

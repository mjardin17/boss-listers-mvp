// pages/api/buddy/offers.js
// GET -> Best Offer rules and the newest logged actions.
// POST { sku, acceptPrice, enabled } -> add or change one rule. Rules are born
// disabled; the owner turns each one on here. Nothing is answered by this route.
const { requireOwnerSession } = require("../../../lib/requireSession");
const { createClient } = require("@supabase/supabase-js");
const offerResponder = require("../../../lib/buddy/offerResponder");
export default async function handler(req, res) {
  const owner = await requireOwnerSession(req, res);
  if (!owner) return;
  res.setHeader("Cache-Control", "no-store");
  try {
    const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
    if (req.method === "GET")
      return res.json({ ok: true, offers: await offerResponder.snapshot(db, owner.tenantId) });
    if (req.method !== "POST") return res.status(405).end();
    const body = req.body || {};
    if (body.decision !== "configure") return res.status(400).end();
    const rule = await offerResponder.configure(db, owner.tenantId, body);
    return res.json({
      ok: true,
      rule,
      message: rule.enabled
        ? `Rule on for ${rule.sku} at $${rule.acceptPrice.toFixed(2)}. Pending offers are answered on the next Morning Run.`
        : `Rule saved for ${rule.sku} but it is off.`,
    });
  } catch (error) {
    return res.status(409).json({ ok: false, error: String(error?.message || error) });
  }
}

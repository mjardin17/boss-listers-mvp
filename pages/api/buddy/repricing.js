const { requireOwnerSession } = require("../../../lib/requireSession");
const { pricing } = require("../../../lib/buddy/pricingReview");
export default async function handler(req, res) {
  const owner = await requireOwnerSession(req, res);
  if (!owner) return;
  res.setHeader("Cache-Control", "no-store");
  try {
    const service = pricing(owner.tenantId);
    if (req.method === "GET") return res.json({ ok: true, repricing: await service.snapshot() });
    if (req.method !== "POST") return res.status(405).end();
    const { decision, marginPct } = req.body || {};
    if (decision === "configure") {
      await service.configure(marginPct);
      return res.json({ ok: true });
    }
    return res.status(400).end();
  } catch {
    return res
      .status(409)
      .json({ ok: false, error: "Check pricing setup, current proposal, stock and minimum margin." });
  }
}

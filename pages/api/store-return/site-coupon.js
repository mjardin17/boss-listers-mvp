const { requireSession } = require("../../../lib/requireSession");
const { activateSameSiteCoupon } = require("../../../lib/storeReturn/codes");
export default async function handler(req, res) {
  if (req.method !== "POST") { res.setHeader("Allow", "POST"); return res.status(405).json({ ok: false, error: "Method not allowed" }); }
  const session = await requireSession(req, res); if (!session) return;
  if (session.role !== "owner") return res.status(403).json({ ok: false, error: "Workspace owner required." });
  try {
    const result = await activateSameSiteCoupon(String(req.body?.codeId || ""), req.body?.externalCouponId, { tenant: session.tenantId });
    return res.status(200).json({ ok: true, ...result });
  } catch (error) {
    return res.status(400).json({ ok: false, error: error.message || "Could not activate source-site coupon." });
  }
}

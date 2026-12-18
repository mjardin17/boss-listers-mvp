// POST: trusted marketplace/order webhook hook. Store keys remain server-side.
const { authorizeStoreCall } = require("../../../lib/storeReturn/apiKey");
const { recordRealOrder, recordRedemptionOrder } = require("../../../lib/storeReturn/orders");

export default async function handler(req, res) {
  if (req.method !== "POST") { res.setHeader("Allow", "POST"); return res.status(405).json({ ok: false, error: "Method not allowed" }); }
  if (!authorizeStoreCall(req)) return res.status(401).json({ ok: false, error: "Unauthorized" });
  try {
    const body = req.body || {};
    const result = await recordRealOrder(body);
    const redemption = body.checkoutRef ? await recordRedemptionOrder({ checkoutRef: body.checkoutRef, stripeSessionId: body.stripeSessionId || body.sourceOrderId, paymentIntentId: body.paymentIntentId, orderId: body.sourceOrderId }) : null;
    return res.status(200).json({ ...result, redemption: redemption ? { ok: true, rewardsIssued: redemption.rewardsIssued || [] } : null });
  } catch (error) {
    console.error("[store-return/order]", error.message);
    return res.status(error.statusCode || 400).json({ ok: false, error: error.message || "Order hook failed." });
  }
}

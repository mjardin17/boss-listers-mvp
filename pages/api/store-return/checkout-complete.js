// Server-to-server thank-you/order-email lookup. Requires the Outpost backend key
// and a paid Stripe session that its verified webhook already stored.
const { authorizeStoreCall } = require("../../../lib/storeReturn/apiKey");
const { normalizedEmail, digest, tenantId, db, decryptJson } = require("../../../lib/storeReturn/shared");

export default async function handler(req, res) {
  if (req.method !== "POST") { res.setHeader("Allow", "POST"); return res.status(405).json({ ok: false, error: "Method not allowed" }); }
  if (!authorizeStoreCall(req)) return res.status(401).json({ ok: false, error: "Unauthorized" });
  try {
    const email = normalizedEmail(req.body?.buyerEmail);
    const sessionId = String(req.body?.stripeSessionId || "");
    if (!/^cs_[A-Za-z0-9_]+$/.test(sessionId)) return res.status(400).json({ ok: false, error: "A valid paid Stripe session is required." });
    const tid = tenantId();
    const buyerHash = digest(`buyer:${email}`);
    const orders = await db("GET", `/store_return_orders?tenant_id=eq.${encodeURIComponent(tid)}&source_site=eq.jardins-outpost&source_order_id=eq.${encodeURIComponent(sessionId)}&buyer_hash=eq.${buyerHash}&select=id,buyer_hash&limit=1`);
    if (!orders?.length) return res.status(404).json({ ok: false, error: "Paid order is not available yet." });
    const cards = await db("GET", `/store_return_cards?tenant_id=eq.${encodeURIComponent(tid)}&order_id=eq.${encodeURIComponent(orders[0].id)}&select=encrypted_code&limit=1`);
    if (!cards?.[0]) return res.status(404).json({ ok: false, error: "Next-purchase offer is not available." });
    const payload = decryptJson(cards[0].encrypted_code);
    const offers = await db("GET", `/store_return_codes?tenant_id=eq.${encodeURIComponent(tid)}&source_order_id=eq.${encodeURIComponent(orders[0].id)}&purpose=eq.next_purchase&select=discount_type,discount_value,expires_at&limit=1`);
    return res.status(200).json({ ok: true, nextPurchaseCode: payload.nextPurchaseCode || null, nextPurchase: offers?.[0] ? { code: payload.nextPurchaseCode || null, discountType: offers[0].discount_type, discountValue: Number(offers[0].discount_value), expiresAt: offers[0].expires_at } : null, loyaltyCodes: payload.loyaltyCodes || [], freeGiftCode: payload.freeGiftCode || null });
  } catch (error) {
    console.warn("[store-return/checkout-complete]", error.message);
    return res.status(400).json({ ok: false, error: "Could not load the thank-you offer." });
  }
}

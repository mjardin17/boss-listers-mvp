const { authorizeStoreCall } = require("../../../lib/storeReturn/apiKey");
const { normalizedEmail, digest, tenantId, db } = require("../../../lib/storeReturn/shared");
const { createReferralLink } = require("../../../lib/storeReturn/codes");
export default async function handler(req, res) {
  if (req.method !== "POST") { res.setHeader("Allow", "POST"); return res.status(405).json({ ok: false, error: "Method not allowed" }); }
  if (!authorizeStoreCall(req)) return res.status(401).json({ ok: false, error: "Unauthorized" });
  try {
    const email = normalizedEmail(req.body?.email);
    const buyerHash = digest(`buyer:${email}`);
    const tid = tenantId();
    const rows = await db("GET", `/store_return_loyalty?tenant_id=eq.${encodeURIComponent(tid)}&buyer_hash=eq.${buyerHash}&select=points,lifetime_points,paid_orders,favorite_categories,last_order_at&limit=1`);
    if (!rows?.length) return res.status(404).json({ ok: false, error: "No loyalty account is associated with this buyer yet." });
    const referral = await createReferralLink({ email }, { tenant: tid });
    const codes = await db("GET", `/store_return_codes?tenant_id=eq.${encodeURIComponent(tid)}&buyer_hash=eq.${buyerHash}&use_count=eq.0&revoked_at=is.null&purpose=in.(loyalty,referral_get,free_gift)&select=id,purpose,discount_type,discount_value,gift_sku,expires_at,encrypted_code&limit=100`);
    const rewards = (codes || []).map((code) => ({ id: code.id, code: require("../../../lib/storeReturn/shared").decryptJson(code.encrypted_code).code, purpose: code.purpose, discountType: code.discount_type, discountValue: Number(code.discount_value), giftSku: code.gift_sku, expiresAt: code.expires_at }));
    return res.status(200).json({ ok: true, loyalty: rows[0], referral, rewards });
  } catch (error) {
    console.warn("[store-return/loyalty]", error.message);
    return res.status(400).json({ ok: false, error: "Could not load loyalty details." });
  }
}

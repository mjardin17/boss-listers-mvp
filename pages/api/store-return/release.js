const { authorizeStoreCall } = require("../../../lib/storeReturn/apiKey");
const { rpc, tenantId } = require("../../../lib/storeReturn/shared");
export default async function handler(req, res) {
  if (req.method !== "POST") { res.setHeader("Allow", "POST"); return res.status(405).json({ ok: false, error: "Method not allowed" }); }
  if (!authorizeStoreCall(req)) return res.status(401).json({ ok: false, error: "Unauthorized" });
  const checkoutRef = String(req.body?.checkoutRef || "");
  if (checkoutRef.length < 8 || checkoutRef.length > 160) return res.status(400).json({ ok: false, error: "Invalid checkout reference." });
  try {
    const released = await rpc("store_return_release_redemption", { p_tenant_id: tenantId(), p_checkout_ref: checkoutRef });
    return res.status(200).json({ ok: true, released: Boolean(released) });
  } catch (error) {
    console.error("[store-return/release]", error.message);
    return res.status(500).json({ ok: false, error: "Could not release that code reservation." });
  }
}

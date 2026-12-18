// Server-to-server checkout call: reserve a personal code before Stripe session creation.
const { authorizeStoreCall } = require("../../../lib/storeReturn/apiKey");
const { validateAndRedeem } = require("../../../lib/storeReturn/codes");

export default async function handler(req, res) {
  if (req.method !== "POST") { res.setHeader("Allow", "POST"); return res.status(405).json({ ok: false, error: "Method not allowed" }); }
  if (!authorizeStoreCall(req)) return res.status(401).json({ ok: false, error: "Unauthorized" });
  try {
    const result = await validateAndRedeem(req.body || {});
    return res.status(result.ok ? 200 : 422).json(result);
  } catch (error) {
    console.warn("[store-return/redeem]", error.message);
    return res.status(400).json({ ok: false, error: "Could not validate that code and buyer. Check details and try again." });
  }
}

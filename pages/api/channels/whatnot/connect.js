// POST /api/channels/whatnot/connect
// Validate the seller's Whatnot PAT, then persist it with the existing
// encrypted marketplace-connection RPC. The plaintext token is never echoed
// or logged and is cleared by the settings UI after this request.
const { requireSession } = require("../../../../lib/requireSession");
const { WhatnotConnector, safeTokenShape } = require("../../../../lib/channels/WhatnotConnector");

export default async function handler(req, res) {
  if (req.method !== "POST") { res.setHeader("Allow", "POST"); return res.status(405).json({ ok: false, error: "Method not allowed" }); }
  const session = await requireSession(req, res);
  if (!session) return;
  if (session.role !== "owner") return res.status(403).json({ ok: false, error: "Only the workspace owner can connect Whatnot." });

  const token = req.body?.personalAccessToken;
  if (!safeTokenShape(token)) return res.status(400).json({ ok: false, error: "Enter a valid Whatnot personal access token." });
  const categoryId = String(req.body?.categoryId || "").trim().slice(0, 80);
  const dimensionProfileId = String(req.body?.dimensionProfileId || "").trim().slice(0, 80);
  if (!categoryId) return res.status(400).json({ ok: false, error: "Enter a Whatnot category ID." });

  const connector = new WhatnotConnector();
  let seller;
  try {
    seller = await connector.authenticateToken(token);
  } catch (error) {
    const status = error.statusCode === 400 ? 400 : error.statusCode === 401 || error.statusCode === 403 ? 400 : 502;
    return res.status(status).json({ ok: false, error: status === 400 ? "Whatnot did not accept that personal access token. Check it and try again." : "Could not verify the Whatnot connection right now." });
  }

  try {
    const response = await fetch(`${process.env.SUPABASE_URL}/rest/v1/rpc/store_marketplace_connection`, {
      method: "POST",
      headers: { apikey: process.env.SUPABASE_ANON_KEY, Authorization: `Bearer ${req.headers.authorization.slice(7)}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        p_marketplace: "whatnot",
        p_environment: "production",
        p_refresh_token: token,
        p_account_identifier: seller.username ? `@${seller.username}` : null,
        p_metadata: { whatnot_category_id: categoryId, whatnot_dimension_profile_id: dimensionProfileId || null },
      }),
      signal: AbortSignal.timeout(12_000),
    });
    if (!response.ok) return res.status(502).json({ ok: false, error: `Could not securely save the Whatnot connection (HTTP ${response.status}).` });
    const baseline = new Date().toISOString();
    await fetch(`${process.env.SUPABASE_URL}/rest/v1/whatnot_order_sync_state?on_conflict=tenant_id`, {
      method: "POST",
      headers: { apikey: process.env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${process.env.SUPABASE_SERVICE_ROLE_KEY}`, "Content-Type": "application/json", Prefer: "resolution=ignore-duplicates,return=minimal" },
      body: JSON.stringify({ tenant_id: session.tenantId, baseline_at: baseline, last_seen_at: baseline }),
      signal: AbortSignal.timeout(8_000),
    }).catch(() => null);
  } catch {
    return res.status(502).json({ ok: false, error: "Could not securely save the Whatnot connection." });
  }
  return res.status(200).json({ ok: true, accountIdentifier: seller.username ? `@${seller.username}` : null });
}

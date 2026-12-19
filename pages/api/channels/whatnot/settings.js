// POST /api/channels/whatnot/settings. Save non-secret draft defaults without
// asking the seller to paste the personal access token a second time.
const { requireSession } = require("../../../../lib/requireSession");
const { WhatnotConnector } = require("../../../../lib/channels/WhatnotConnector");

export default async function handler(req, res) {
  if (req.method !== "POST") { res.setHeader("Allow", "POST"); return res.status(405).json({ ok: false, error: "Method not allowed" }); }
  const session = await requireSession(req, res);
  if (!session) return;
  if (session.role !== "owner") return res.status(403).json({ ok: false, error: "Only the workspace owner can change Whatnot settings." });
  const categoryId = String(req.body?.categoryId || "").trim().slice(0, 80);
  const dimensionProfileId = String(req.body?.dimensionProfileId || "").trim().slice(0, 80);
  if (!categoryId || !dimensionProfileId) return res.status(400).json({ ok: false, error: "Choose both a Whatnot category and shipping profile." });
  const connector = new WhatnotConnector();
  try {
    const token = await connector._getAccessToken(session.tenantId);
    const seller = await connector.authenticateToken(token);
    const response = await fetch(`${process.env.SUPABASE_URL}/rest/v1/rpc/store_marketplace_connection`, {
      method: "POST",
      headers: { apikey: process.env.SUPABASE_ANON_KEY, Authorization: req.headers.authorization, "Content-Type": "application/json" },
      body: JSON.stringify({ p_marketplace: "whatnot", p_environment: "production", p_refresh_token: token, p_account_identifier: seller.username ? `@${seller.username}` : null, p_metadata: { whatnot_category_id: categoryId, whatnot_dimension_profile_id: dimensionProfileId } }),
      signal: AbortSignal.timeout(12_000),
    });
    if (!response.ok) return res.status(502).json({ ok: false, error: `Could not save Whatnot settings (HTTP ${response.status}).` });
    return res.status(200).json({ ok: true });
  } catch {
    return res.status(502).json({ ok: false, error: "Could not save Whatnot settings." });
  }
}

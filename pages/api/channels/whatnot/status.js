// GET /api/channels/whatnot/status?live=true. Never returns token material.
const { requireSession } = require("../../../../lib/requireSession");
const { WhatnotConnector } = require("../../../../lib/channels/WhatnotConnector");

export default async function handler(req, res) {
  if (req.method !== "GET") { res.setHeader("Allow", "GET"); return res.status(405).json({ ok: false, error: "Method not allowed" }); }
  const session = await requireSession(req, res);
  if (!session) return;
  try {
    const rpc = await fetch(`${process.env.SUPABASE_URL}/rest/v1/rpc/get_marketplace_connection_status`, {
      method: "POST",
      headers: { apikey: process.env.SUPABASE_ANON_KEY, Authorization: req.headers.authorization, "Content-Type": "application/json" },
      body: JSON.stringify({ p_marketplace: "whatnot" }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!rpc.ok) return res.status(502).json({ ok: false, error: `Whatnot status check failed (HTTP ${rpc.status}).` });
    const rows = await rpc.json();
    const row = Array.isArray(rows) ? rows[0] : rows;
    const connected = Boolean(row?.connected);
    let live = null;
    let settings = null;
    if (connected) {
      const connector = new WhatnotConnector();
      if (req.query.live === "true") live = await connector.testTenantConnection(session.tenantId);
      const metadata = await connector.getTenantMetadata(session.tenantId).catch(() => ({}));
      settings = { categoryId: metadata.whatnot_category_id || "", dimensionProfileId: metadata.whatnot_dimension_profile_id || "" };
    }
    return res.status(200).json({ ok: true, connected, accountIdentifier: row?.account_identifier || null, live, settings });
  } catch {
    return res.status(502).json({ ok: false, error: "Whatnot status check failed." });
  }
}

// POST /api/channels/whatnot/disconnect. Removes only this tenant's encrypted PAT.
const { requireSession } = require("../../../../lib/requireSession");

export default async function handler(req, res) {
  if (req.method !== "POST") { res.setHeader("Allow", "POST"); return res.status(405).json({ ok: false, error: "Method not allowed" }); }
  const session = await requireSession(req, res);
  if (!session) return;
  if (session.role !== "owner") return res.status(403).json({ ok: false, error: "Only the workspace owner can disconnect Whatnot." });
  try {
    const response = await fetch(`${process.env.SUPABASE_URL}/rest/v1/rpc/disconnect_marketplace_connection`, {
      method: "POST",
      headers: { apikey: process.env.SUPABASE_ANON_KEY, Authorization: req.headers.authorization, "Content-Type": "application/json" },
      body: JSON.stringify({ p_marketplace: "whatnot", p_environment: "production" }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) return res.status(502).json({ ok: false, error: `Whatnot disconnect failed (HTTP ${response.status}).` });
    return res.status(200).json({ ok: true, disconnected: Boolean(await response.json()) });
  } catch {
    return res.status(502).json({ ok: false, error: "Could not disconnect Whatnot." });
  }
}

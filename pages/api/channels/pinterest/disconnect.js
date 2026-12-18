// POST /api/channels/pinterest/disconnect — remove this tenant's Pinterest token.
const { requireSession } = require("../../../../lib/requireSession");
const { deletePinterestCredentials } = require("../../../../lib/pinterestTenant");

export default async function handler(req, res) {
  if (req.method !== "POST") { res.setHeader("Allow", "POST"); return res.status(405).json({ ok: false, error: "Method not allowed" }); }
  const session = await requireSession(req, res);
  if (!session) return;
  if (session.role !== "owner") return res.status(403).json({ ok: false, error: "Only the workspace owner can disconnect Pinterest." });
  try {
    await deletePinterestCredentials(session.tenantId);
    return res.status(200).json({ ok: true, disconnected: true });
  } catch (error) {
    console.error("[pinterest/disconnect]", error.message);
    return res.status(502).json({ ok: false, error: "Could not disconnect Pinterest." });
  }
}

// GET /api/channels/pinterest/status — tenant-owned login plus a safe real read.
const { requireSession } = require("../../../../lib/requireSession");
const pinterest = require("../../../../lib/pinterestTenant");

export default async function handler(req, res) {
  if (req.method !== "GET") { res.setHeader("Allow", "GET"); return res.status(405).json({ ok: false, error: "Method not allowed" }); }
  const session = await requireSession(req, res);
  if (!session) return;
  res.setHeader("Cache-Control", "no-store");
  const owner = process.env.PLATFORM_OWNER_TENANT_ID;
  const allowEnv = Boolean(owner && String(session.tenantId).toLowerCase() === String(owner).toLowerCase());
  return res.status(200).json(await pinterest.getPinterestConnectionStatus(session.tenantId, { allowEnv }));
}

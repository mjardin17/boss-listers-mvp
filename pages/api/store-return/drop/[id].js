const { requireSession } = require("../../../../lib/requireSession");
const { approveDrop, sendApprovedDrop } = require("../../../../lib/storeReturn/dropOfTheDay");

export default async function handler(req, res) {
  if (req.method !== "POST") { res.setHeader("Allow", "POST"); return res.status(405).json({ ok: false, error: "Method not allowed" }); }
  const session = await requireSession(req, res); if (!session) return;
  if (session.role !== "owner") return res.status(403).json({ ok: false, error: "Workspace owner required." });
  try {
    const drop = await approveDrop(String(req.query.id || ""), session.userId, { tenant: session.tenantId });
    const result = await sendApprovedDrop(drop, session.tenantId);
    return res.status(200).json({ ok: true, dropId: drop.id, sent: result.sent, complete: result.complete });
  } catch (error) {
    console.error("[store-return/drop-approve]", error.message);
    return res.status(error.statusCode || 409).json({ ok: false, error: error.message || "Drop could not be approved." });
  }
}

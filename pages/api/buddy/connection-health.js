const { requireSession } = require("../../../lib/requireSession");
const { getConnectionHealth } = require("../../../lib/connectionKeeper");

export default async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireSession(req, res);
  if (!session) return;

  const result = await getConnectionHealth(session.tenantId, process.env, session.userId);
  return res.status(200).json({ ok: true, checkedAt: new Date().toISOString(), ...result });
}

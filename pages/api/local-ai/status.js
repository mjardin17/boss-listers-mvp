// GET /api/local-ai/status
// Live reachability of local Ollama and discovered Pinokio apps.
// Auth: same requireSession gate as every other /api route.

const { requireSession } = require("../../../lib/requireSession");
const { getLocalAiStatus } = require("../../../lib/localAi");

export default async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  const session = await requireSession(req, res);
  if (!session) return;

  try {
    const status = await getLocalAiStatus();
    return res.status(200).json({ ok: true, ...status });
  } catch (err) {
    console.error("[local-ai/status]", err.message);
    return res.status(500).json({ ok: false, error: "Failed to probe local AI" });
  }
}

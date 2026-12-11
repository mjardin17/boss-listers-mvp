// GET /api/local-ai/models -> installed Ollama models, discovered server-side only.
import type { NextApiRequest, NextApiResponse } from "next";
import { listLocalModels } from "../../../lib/assistant/providerRouter";

const { requireSession } = require("../../../lib/requireSession");

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireSession(req, res);
  if (!session) return;
  try {
    const models = await listLocalModels();
    return res.status(200).json({ ok: true, models });
  } catch {
    return res.status(200).json({ ok: true, models: [], note: "Ollama is not reachable from this server." });
  }
}

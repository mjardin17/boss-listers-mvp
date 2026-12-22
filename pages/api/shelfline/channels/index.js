// GET /api/shelfline/channels — proxy Shelfline GET /api/channels/list to the UI.
// BossListers never stores YouTube tokens; channel connection state comes from Shelfline.
import type { NextApiRequest, NextApiResponse } from "next";

const { requireSession } = require("../../../../lib/requireSession");
const { listChannels, loadStoredSettingsIntoEnv } = require("../../../../lib/shelflineClient");

export const config = { api: { bodyParser: { sizeLimit: "1mb" } } };

export default async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireSession(req, res);
  if (!session) return undefined;

  res.setHeader("Cache-Control", "private, no-store, max-age=0");

  try {
    const env = { ...process.env };
    await loadStoredSettingsIntoEnv(env);
    const result = await listChannels(fetch, env);
    return res.status(200).json(result);
  } catch (error) {
    console.error("[shelfline/channels]", error.message);
    return res.status(500).json({ ok: false, error: "Could not load channels from Shelfline.", channels: [], offline: true });
  }
}

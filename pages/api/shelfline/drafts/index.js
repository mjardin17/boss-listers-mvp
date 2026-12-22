// POST /api/shelfline/drafts — proxy POST /api/drafts to Shelfline.
// BossListers sends a completed draft for Shelfline review; nothing uploads to YouTube from here.
import type { NextApiRequest, NextApiResponse } from "next";

const { requireSession } = require("../../../../lib/requireSession");
const { postDraft, loadStoredSettingsIntoEnv } = require("../../../../lib/shelflineClient");

export const config = { api: { bodyParser: { sizeLimit: "2mb" } } };

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireSession(req, res);
  if (!session) return undefined;

  res.setHeader("Cache-Control", "private, no-store, max-age=0");

  try {
    const env = { ...process.env };
    await loadStoredSettingsIntoEnv(env);
    const draft = req.body || {};
    if (!draft.channelId) {
      return res.status(400).json({ ok: false, error: "channelId is required." });
    }
    const result = await postDraft(draft, fetch, env);
    if (result.offline) {
      return res.status(200).json({ ok: false, offline: true, reason: result.reason });
    }
    if (!result.ok) {
      return res.status(400).json({ ok: false, error: result.error || "Shelfline rejected the draft." });
    }
    return res.status(200).json({ ok: true, draftId: result.draftId, status: result.status });
  } catch (error) {
    console.error("[shelfline/drafts]", error.message);
    return res.status(500).json({ ok: false, error: "Could not send draft to Shelfline." });
  }
}

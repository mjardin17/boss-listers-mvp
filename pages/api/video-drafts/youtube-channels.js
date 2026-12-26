// GET /api/video-drafts/youtube-channels
// Read-only list of this user's pickable YouTube channels for the video
// draft picker (Cards, Diecast, or any channel Josh added and connected).
// Safe metadata only — never tokens. Channel connect/remove happens in
// Connected accounts, never here.
const { requireSession } = require("../../../lib/requireSession");
const { listYouTubeChannelOptions } = require("../../../lib/videoDraft");

export default async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireSession(req, res);
  if (!session) return undefined;

  res.setHeader("Cache-Control", "private, no-store, max-age=0");
  try {
    const channels = await listYouTubeChannelOptions({ ownerUserId: session.userId });
    return res.status(200).json({ ok: true, channels });
  } catch (error) {
    console.error("[video-drafts/youtube-channels]", error.message);
    return res.status(200).json({ ok: true, channels: [] });
  }
}

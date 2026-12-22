// GET /api/channel-videos — list channels + category mapping
// PUT /api/channel-videos — save channel settings (name, style notes, tags, footer, group)
// PUT /api/channel-videos/categories — save category -> channel group mapping

const { requireSession } = require("../../../lib/requireSession");
const {
  listChannels,
  saveChannel,
  deleteChannel,
  updateChannelConnection,
  getCategoryMapping,
  saveCategoryMapping,
} = require("../../../lib/channelVideos");

export const config = { api: { bodyParser: { sizeLimit: "1mb" } } };

export default async function handler(req, res) {
  if (req.method !== "GET" && req.method !== "PUT") {
    res.setHeader("Allow", "GET, PUT");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireSession(req, res);
  if (!session) return undefined;

  res.setHeader("Cache-Control", "private, no-store, max-age=0");

  try {
    if (req.method === "GET") {
      const [channels, mapping] = await Promise.all([listChannels(), getCategoryMapping()]);
      return res.status(200).json({ ok: true, channels, categoryMapping: mapping });
    }

    const body = req.body || {};
    const action = String(body.action || "").trim();

    if (action === "save_category_mapping") {
      const mapping = body.categoryMapping;
      if (!mapping || typeof mapping !== "object") {
        return res.status(400).json({ ok: false, error: "categoryMapping is required." });
      }
      const saved = await saveCategoryMapping(mapping);
      return res.status(200).json({ ok: true, categoryMapping: saved });
    }

    if (action === "save_channel") {
      const channel = body.channel;
      if (!channel || !channel.id || !channel.name) {
        return res.status(400).json({ ok: false, error: "Channel id and name are required." });
      }
      const saved = await saveChannel(channel);
      return res.status(200).json({ ok: true, channel: saved });
    }

    if (action === "delete_channel") {
      if (!body.channelId) {
        return res.status(400).json({ ok: false, error: "channelId is required." });
      }
      await deleteChannel(body.channelId);
      return res.status(200).json({ ok: true });
    }

    if (action === "update_connection") {
      const { channelId, youtubeChannelId, status } = body;
      if (!channelId) {
        return res.status(400).json({ ok: false, error: "channelId is required." });
      }
      const updated = await updateChannelConnection(channelId, youtubeChannelId, status);
      if (!updated) {
        return res.status(404).json({ ok: false, error: "Channel not found." });
      }
      return res.status(200).json({ ok: true, channel: updated });
    }

    return res.status(400).json({ ok: false, error: "Unknown action." });
  } catch (error) {
    console.error("[channel-videos]", error.message);
    return res.status(500).json({ ok: false, error: "Channel videos operation failed." });
  }
}

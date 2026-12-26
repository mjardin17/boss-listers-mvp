// POST /api/video-drafts — create a video draft from real item data
// GET /api/video-drafts — list drafts for the tenant

const { requireSession } = require("../../../lib/requireSession");
const { enforceTenantRateLimit } = require("../../../lib/rateLimit");
const { createDraft, listDrafts } = require("../../../lib/videoDraft");
const { resolveChannelForItems } = require("../../../lib/channelVideos");

export const config = { api: { bodyParser: { sizeLimit: "2mb" } }, maxDuration: 60 };

export default async function handler(req, res) {
  if (req.method !== "GET" && req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireSession(req, res);
  if (!session) return undefined;
  if (!enforceTenantRateLimit(session, res, "video-drafts", { max: 30 })) return undefined;

  res.setHeader("Cache-Control", "private, no-store, max-age=0");
  const tenantId = session.tenantId;

  try {
    if (req.method === "GET") {
      const limit = Number(req.query.limit || 50);
      const drafts = await listDrafts(tenantId, limit);
      return res.status(200).json({ ok: true, drafts });
    }

    const body = req.body || {};
    const { items, channel, format, stockCommercial, voiceoverEnabled, captionsEnabled, voice, captionStyle, youtubeChannelId, lotCommercial } = body;
    if (!items || !Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ ok: false, error: "At least one item is required." });
    }
    const resolvedChannel = channel && channel.name ? channel : await resolveChannelForItems(items);

    const draft = await createDraft({
      items,
      channel: resolvedChannel || null,
      format: format || "short",
      tenantId,
      ownerUserId: session.userId,
      voiceoverEnabled,
      captionsEnabled,
      voice: voice || null,
      captionStyle: captionStyle || null,
      // Optional YouTube channel pick (connected channel id). Default comes
      // from the item category via the editable mapping; always changeable.
      youtubeChannelId: typeof youtubeChannelId === "string" ? youtubeChannelId : null,
      // Stock commercial placement (single item or 3-6 item roundup). The
      // builder validates photo/title/guards and throws user-facing errors.
      stockCommercial: stockCommercial || null,
      // Lot commercial placement (group photo 2s -> each item 2s -> 2s closing card).
      lotCommercial: lotCommercial || null,
    });

    return res.status(201).json({ ok: true, draft });
  } catch (error) {
    console.error("[video-drafts]", error.message);
    // Placement/guard errors are safe to show (no internals, no secrets).
    const wantsPlacement = Boolean(req.body && (req.body.stockCommercial || req.body.lotCommercial));
    const status = error.statusCode === 403 || error.statusCode === 400 || (wantsPlacement && error.message && error.message.length < 400) ? (error.statusCode || 400) : null;
    if (status) return res.status(status).json({ ok: false, error: error.message });
    return res.status(500).json({ ok: false, error: "Failed to create video draft." });
  }
}

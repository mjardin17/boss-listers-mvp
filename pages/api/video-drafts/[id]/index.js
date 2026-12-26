// GET /api/video-drafts/[id] — get a single draft
// PUT /api/video-drafts/[id] — update draft status (approve, mark ready_for_review, etc.)

const { requireSession } = require("../../../../lib/requireSession");
const { enforceTenantRateLimit } = require("../../../../lib/rateLimit");
const {
  getDraft,
  updateDraftStatus,
  markReadyForReview,
  markApproved,
  markPublished,
  markFailed,
  markDeclined,
  scheduleDraft,
  setDraftYouTubeChannel,
} = require("../../../../lib/videoDraft");

export const config = { api: { bodyParser: { sizeLimit: "1mb" } }, maxDuration: 30 };

export default async function handler(req, res) {
  const { id } = req.query;
  if (req.method !== "GET" && req.method !== "PUT") {
    res.setHeader("Allow", "GET, PUT");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireSession(req, res);
  if (!session) return undefined;
  if (!enforceTenantRateLimit(session, res, "video-draft-id", { max: 30 })) return undefined;

  res.setHeader("Cache-Control", "private, no-store, max-age=0");
  const tenantId = session.tenantId;

  try {
    const draft = await getDraft(String(id));
    if (!draft) {
      return res.status(404).json({ ok: false, error: "Draft not found." });
    }
    if (draft.tenantId !== tenantId) {
      return res.status(403).json({ ok: false, error: "Not your draft." });
    }

    if (req.method === "GET") {
      return res.status(200).json({ ok: true, draft });
    }

    const body = req.body || {};
    const action = String(body.action || "").trim();

    if (action === "approve") {
      // Approval gate: marks ready_for_review. Nothing uploads from BossListers.
      const updated = await markReadyForReview(String(id));
      return res.status(200).json({ ok: true, draft: updated, message: "Draft marked ready for review. Publishing happens in Shelfline only after you tap approve there." });
    }

    if (action === "decline") {
      const updated = await markDeclined(String(id), body.reason);
      return res.status(200).json({ ok: true, draft: updated, message: "Draft declined. Nothing was published." });
    }

    if (action === "set_youtube_channel") {
      const channelId = String(body.channelId || "").trim();
      try {
        const updated = await setDraftYouTubeChannel(String(id), channelId, { source: "manual" });
        if (!updated) {
          return res.status(404).json({ ok: false, error: "Draft not found." });
        }
        return res.status(200).json({
          ok: true,
          draft: updated,
          message: `Video draft now goes to ${updated.youtubeChannelTitle}. Draft-only — nothing posts until you approve and it publishes in Shelfline.`,
        });
      } catch (err) {
        return res.status(err.statusCode || 400).json({ ok: false, error: err.message || "Could not set the YouTube channel." });
      }
    }

    if (action === "schedule") {
      const slot = body.scheduledFor === undefined ? null : body.scheduledFor;
      try {
        const updated = await scheduleDraft(String(id), slot);
        return res.status(200).json({
          ok: true,
          draft: updated,
          message: updated?.scheduledFor
            ? `Draft scheduled for ${updated.scheduledFor}. Nothing publishes automatically.`
            : "Draft schedule slot cleared.",
        });
      } catch (err) {
        return res.status(400).json({ ok: false, error: err.message || "Invalid schedule date." });
      }
    }

    if (action === "mark_shelfline_sent") {
      const updated = await updateDraftStatus(String(id), {
        shelflineDraftId: body.shelflineDraftId || null,
        shelflineStatus: "sent",
        shelflineError: null,
      });
      return res.status(200).json({ ok: true, draft: updated });
    }

    if (action === "mark_published") {
      const updated = await markPublished(String(id), body.videoUrl);
      return res.status(200).json({ ok: true, draft: updated });
    }

    if (action === "mark_failed") {
      const updated = await markFailed(String(id), body.reason || "Unknown failure.");
      return res.status(200).json({ ok: true, draft: updated });
    }

    return res.status(400).json({ ok: false, error: "Unknown action." });
  } catch (error) {
    console.error("[video-drafts/:id]", error.message);
    return res.status(500).json({ ok: false, error: "Draft operation failed." });
  }
}

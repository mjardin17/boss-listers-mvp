// GET /api/video-drafts/[id] — get a single draft
// PUT /api/video-drafts/[id] — update draft status (approve, mark ready_for_review, etc.)
import type { NextApiRequest, NextApiResponse } from "next";

const { requireSession } = require("../../../../lib/requireSession");
const { enforceTenantRateLimit } = require("../../../../lib/rateLimit");
const {
  getDraft,
  markReadyForReview,
  markApproved,
  markPublished,
  markFailed,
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

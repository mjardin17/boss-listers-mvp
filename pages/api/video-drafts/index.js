// POST /api/video-drafts — create a video draft from real item data
// GET /api/video-drafts — list drafts for the tenant
import type { NextApiRequest, NextApiResponse } from "next";

const { requireSession } = require("../../../lib/requireSession");
const { enforceTenantRateLimit } = require("../../../lib/rateLimit");
const { createDraft, listDrafts } = require("../../../lib/videoDraft");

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
    const { items, channel, format } = body;
    if (!items || !Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ ok: false, error: "At least one item is required." });
    }
    if (!channel || !channel.name) {
      return res.status(400).json({ ok: false, error: "A channel is required." });
    }

    const draft = await createDraft({
      items,
      channel,
      format: format || "short",
      tenantId,
      ownerUserId: session.userId,
    });

    return res.status(201).json({ ok: true, draft });
  } catch (error) {
    console.error("[video-drafts]", error.message);
    return res.status(500).json({ ok: false, error: "Failed to create video draft." });
  }
}

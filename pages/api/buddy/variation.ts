// pages/api/buddy/variation.ts
// POST { action:"suggest", photos:[{imageBase64, mediaType}] } -> { draft, reply }
// POST { action:"edit", draft, instruction } -> { draft, reply }
// Read-only: nothing is saved or posted. The client saves through /api/listings/variation-drafts.
import type { NextApiRequest, NextApiResponse } from "next";

const { requireSession } = require("../../../lib/requireSession");
const { enforceTenantRateLimit } = require("../../../lib/rateLimit");
const { suggestVariation, editVariation, MAX_PHOTOS } = require("../../../lib/buddy/variation");

export const config = { api: { bodyParser: { sizeLimit: "40mb" } } };

const MAX_BYTES = 6 * 1024 * 1024;
const MIMES = ["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"];

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireSession(req, res);
  if (!session) return;
  if (!enforceTenantRateLimit(session, res, "buddy-variation", { max: 40 })) return;
  try {
    if (req.body?.action === "edit") {
      const out = await editVariation({ draft: req.body.draft, instruction: req.body.instruction });
      return res.status(out.ok ? 200 : 400).json(out);
    }
    const raw = Array.isArray(req.body?.photos) ? req.body.photos : [];
    if (raw.length > MAX_PHOTOS) return res.status(400).json({ ok: false, error: `Send no more than ${MAX_PHOTOS} photos.` });
    const photos = [];
    let totalBytes = 0;
    for (const p of raw) {
      const bytes = Buffer.from(typeof p?.imageBase64 === "string" ? p.imageBase64 : "", "base64");
      if (!bytes.length || bytes.length > MAX_BYTES) return res.status(400).json({ ok: false, error: "Each photo must be under 6 MB." });
      totalBytes += bytes.length;
      if (totalBytes > 28 * 1024 * 1024) return res.status(413).json({ ok: false, error: "That photo batch is too large. Send fewer photos or choose smaller images." });
      photos.push({ bytes, mime: MIMES.includes(p?.mediaType) ? p.mediaType : "image/jpeg" });
    }
    const out = await suggestVariation({ photos, photosPerOption: req.body?.photosPerOption });
    return res.status(out.ok ? 200 : 400).json(out);
  } catch (error: unknown) {
    console.error("[buddy/variation]", error instanceof Error ? error.message : error);
    return res.status(502).json({ ok: false, error: "I couldn't read those just now. Try again." });
  }
}

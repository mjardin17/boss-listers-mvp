// pages/api/buddy/photo.ts
// POST { imageBase64, mediaType } -> { reply, kind, title, fields, tiers?, draft }
// Reads a photo dropped in the buddy chat. Read-only: nothing is saved or posted here.
import type { NextApiRequest, NextApiResponse } from "next";
import { extractJson, generateText } from "../../../lib/assistant/providerRouter";
import { loungeAllowsPaid } from "../../../lib/buddy/lessons";

const { requireSession } = require("../../../lib/requireSession");
const { readPhoto } = require("../../../lib/buddy/photo");

export const config = { api: { bodyParser: { sizeLimit: "8mb" } }, maxDuration: 180 };

const MAX_BYTES = 6 * 1024 * 1024;
const MIMES = ["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"];

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireSession(req, res);
  if (!session) return;
  const b64 = typeof req.body?.imageBase64 === "string" ? req.body.imageBase64 : "";
  const mime = MIMES.includes(req.body?.mediaType) ? req.body.mediaType : "image/jpeg";
  const bytes = Buffer.from(b64, "base64");
  if (!bytes.length || bytes.length > MAX_BYTES) return res.status(400).json({ ok: false, error: "Send one photo under 6 MB." });
  try {
    const allowPaid = await loungeAllowsPaid();
    const out = await readPhoto({ bytes, mime, generateTextImpl: generateText, providerOptions: { allowPaid, validateText: (text: string) => extractJson(text) } });
    return res.status(out.ok ? 200 : 503).json(out);
  } catch (error: unknown) {
    console.error("[buddy/photo]", error instanceof Error ? error.message : error);
    return res.status(502).json({ ok: false, error: "I couldn't read that photo just now. Try again." });
  }
}

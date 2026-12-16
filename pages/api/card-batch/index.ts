// GET  -> every scanned card in the owner's vault, newest first
// POST -> one photo in, every card in it found, cropped and saved to the vault for review
import type { NextApiRequest, NextApiResponse } from "next";
import sharp from "sharp";
import { batchDeps, failure, forPage } from "../../../lib/cardBatch/server";

const { requireSession } = require("../../../lib/requireSession");
const { enforceTenantRateLimit } = require("../../../lib/rateLimit");
const { listCards } = require("../../../lib/cardVault");
const { scanPhoto } = require("../../../lib/cardBatch/service");

export const config = { api: { bodyParser: { sizeLimit: "28mb" } }, maxDuration: 180 };

const MAX_BYTES = 20 * 1024 * 1024;
const MAX_PIXELS = 60_000_000;
const FORMATS: Record<string, { type: string; extension: string }> = {
  jpeg: { type: "image/jpeg", extension: "jpg" },
  png: { type: "image/png", extension: "png" },
  webp: { type: "image/webp", extension: "webp" },
};

async function readPhoto(base64: unknown) {
  const refuse = (message: string, status: number) => Object.assign(new Error(message), { status });
  if (typeof base64 !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) throw refuse("Choose a photo first.", 400);
  const photo = Buffer.from(base64, "base64");
  if (!photo.length || photo.length > MAX_BYTES) throw refuse("That photo is too large. Use one under 20 MB.", 413);
  const meta = await sharp(photo, { limitInputPixels: MAX_PIXELS }).metadata().catch(() => null);
  const format = meta?.format ? FORMATS[meta.format] : null;
  if (!format) throw refuse("Use a JPEG, PNG or WebP photo.", 415);
  return { photo, mediaType: format.type, extension: format.extension };
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "GET" && req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireSession(req, res);
  if (!session) return undefined;
  if (!enforceTenantRateLimit(session, res, `card-batch-${req.method}`, { max: req.method === "POST" ? 6 : 60 })) return undefined;
  try {
    const deps = batchDeps(session);
    if (req.method === "GET") {
      const cards = (await listCards(deps.vault)).filter((card: any) => card.fields?.scan);
      return res.status(200).json({ ok: true, cards: await Promise.all(cards.map((card: any) => forPage(deps.vault, card))) });
    }
    const input = await readPhoto(req.body?.imageBase64);
    const result = await scanPhoto({ userId: session.userId, ...input, single: req.body?.mode === "single", deps });
    return res.status(201).json({ ok: true, ...result, cards: await Promise.all(result.cards.map((card: any) => forPage(deps.vault, card))) });
  } catch (error) {
    const { status, message } = failure(error, "The scan did not finish. Cards already found are safe in your vault.");
    if (status === 500) console.error("[card-batch] failed:", (error as Error)?.message);
    return res.status(status).json({ ok: false, error: message });
  }
}

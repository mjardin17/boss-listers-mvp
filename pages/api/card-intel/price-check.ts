// POST /api/card-intel/price-check
// Multi-source price check (Part C) + optional slab label scan via free vision reader.
// Owner-authenticated via requireSession. Never scrapes; sold slot stays empty ("Sold prices: not connected").

import type { NextApiRequest, NextApiResponse } from "next";
import sharp from "sharp";
import { generateText } from "../../../lib/assistant/providerRouter";

const { requireSession } = require("../../../lib/requireSession");
const { enforceTenantRateLimit } = require("../../../lib/rateLimit");
const { checkCardPrices } = require("../../../lib/cardIntel/priceCheck");
const { readSlabLabel, auditSlab, verifySlabCert, buildGradedPriceMatrix } = require("../../../lib/cardIntel/slab");

export const config = { api: { bodyParser: { sizeLimit: "16mb" } }, maxDuration: 60 };

const MAX_BYTES = 12 * 1024 * 1024;
const FORMATS: Record<string, string> = {
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
};

async function parseOptionalPhoto(base64: unknown) {
  if (!base64) return null;
  if (typeof base64 !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) {
    throw Object.assign(new Error("Invalid photo data."), { status: 400 });
  }
  const photo = Buffer.from(base64, "base64");
  if (!photo.length || photo.length > MAX_BYTES) {
    throw Object.assign(new Error("Photo must be under 12 MB."), { status: 413 });
  }
  const meta = await sharp(photo, { limitInputPixels: 40_000_000 }).metadata().catch(() => null);
  const mediaType = meta?.format ? FORMATS[meta.format] : null;
  if (!mediaType) throw Object.assign(new Error("Use a JPEG, PNG, or WebP photo."), { status: 415 });
  return { photo, mediaType };
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireSession(req, res);
  if (!session) return undefined;
  if (!enforceTenantRateLimit(session, res, "card-intel-price-check", { max: 30 })) return undefined;

  res.setHeader("Cache-Control", "private, no-store, max-age=0");

  try {
    const body = req.body || {};

    // Action 1: Scan a slab label from a photo using the free vision reader.
    if (body.action === "scan_slab") {
      const parsed = await parseOptionalPhoto(body.imageBase64);
      if (!parsed) return res.status(400).json({ ok: false, error: "Choose a slab photo first." });
      const result = await readSlabLabel({ ...parsed, generateText });
      const existingCerts = Array.isArray(body.existingCerts) ? body.existingCerts : [];
      const audit = auditSlab({ slab: result.slab, cardSeen: result.cardSeen, existingCerts });
      return res.status(200).json({ ok: true, ...result, audit });
    }

    // Action 2: Check official cert verification slot (returns official URL + not_connected when no API configured).
    if (body.action === "verify_cert") {
      const result = await verifySlabCert({ company: body.company, certNumber: body.certNumber });
      return res.status(200).json({ ok: true, verification: result });
    }

    // Default action: Multi-source price check (Part C).
    const comparison = await checkCardPrices({
      fields: body.fields || {},
      tcgcsv: body.tcgcsv || null,
      tcgdex: body.tcgdex || null,
      cardmarket: body.cardmarket || null,
      eurUsdRate: body.eurUsdRate || null,
      typed: body.typed || null,
      maxGapPercent: body.maxGapPercent ?? null,
      graded: body.graded || null,
    });

    const gradedMatrix = Array.isArray(body.gradedQuotes)
      ? buildGradedPriceMatrix(body.gradedQuotes)
      : buildGradedPriceMatrix([]);

    return res.status(200).json({ ok: true, comparison, gradedMatrix });
  } catch (err: any) {
    const status = Number.isInteger(err?.status) && err.status >= 400 && err.status < 500 ? err.status : 500;
    if (status === 500) console.error("[card-intel/price-check] failed:", err?.message);
    return res.status(status).json({
      ok: false,
      error: status < 500 ? err.message : "Could not complete the price check right now.",
    });
  }
}

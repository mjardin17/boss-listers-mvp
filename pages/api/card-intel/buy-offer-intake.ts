// POST /api/card-intel/buy-offer-intake
// Part B (1 & 1b): "DROP IT ALL IN AT ONCE" intake endpoint.
// Reuses the EXISTING batch splitter (lib/cardBatch/python.js), free photo readers
// (lib/cardBatch/reader.js), and TCGdex + TCGCSV catalog (lib/cardBatch/catalog.js),
// while keeping every card strictly separate from card_vault until "I bought it".

import type { NextApiRequest, NextApiResponse } from "next";
import { generateText } from "../../../lib/assistant/providerRouter";

const { requireSession } = require("../../../lib/requireSession");
const { enforceTenantRateLimit } = require("../../../lib/rateLimit");
const { detectCards, comparePictures } = require("../../../lib/cardBatch/python");
const { countCards, readCards, readNumbers } = require("../../../lib/cardBatch/reader");
const { numberStrip } = require("../../../lib/cardBatch/strip");
const { createCatalog } = require("../../../lib/cardBatch/catalog");
const { ingestDropBatch, sniffImageMediaType, MAX_FILE_BYTES } = require("../../../lib/cardIntel/bulkIntake");
const { processOfferPhoto, matchListItemToCatalog } = require("../../../lib/cardIntel/buyOfferIntakeRunner");

export const config = { api: { bodyParser: { sizeLimit: "45mb" } }, maxDuration: 120 };

const sharedCatalog = createCatalog();

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireSession(req, res);
  if (!session) return undefined;
  if (!enforceTenantRateLimit(session, res, "card-intel-buy-offer-intake", { max: 40 })) return undefined;

  res.setHeader("Cache-Control", "private, no-store, max-age=0");

  try {
    const body = req.body || {};
    const action = String(body.action || "unpack");

    // 1. UNPACK: takes photos, ZIPs, PDFs, CSV/TSV/XLSX files, and/or pasted text.
    //    Validates safety limits, detects duplicate files, parses card lists, and hands back
    //    individual photos for progress-tracked scanning.
    if (action === "unpack") {
      const rawFiles = Array.isArray(body.files) ? body.files : [];
      const files = rawFiles.map((f: any) => ({
        fileName: String(f?.fileName || "file"),
        mediaType: f?.mediaType || "",
        buffer: typeof f?.base64 === "string" ? Buffer.from(f.base64, "base64") : Buffer.alloc(0),
      }));

      const result = await ingestDropBatch({
        files,
        pastedText: typeof body.pastedText === "string" ? body.pastedText : "",
        existingHashes: Array.isArray(body.existingHashes) ? body.existingHashes : [],
        columnMap: body.columnMap && typeof body.columnMap === "object" ? body.columnMap : null,
      });

      return res.status(200).json({
        ok: true,
        photos: result.photos.map((p: any) => ({
          fileName: p.fileName,
          mediaType: p.mediaType,
          extension: p.extension,
          hash: p.hash,
          base64: p.buffer.toString("base64"),
        })),
        listItems: result.listItems,
        warnings: result.warnings,
        errors: result.errors,
        duplicates: result.duplicates,
        newHashes: result.newHashes,
        needsColumnMapping: result.needsColumnMapping,
        detectedHeaders: result.detectedHeaders,
        suggestedMapping: result.suggestedMapping,
      });
    }

    // 2. SCAN_PHOTO: splits ONE photo (e.g., 9-pocket binder page or single card) into cards,
    //    reads each crop with free readers, matches catalog & price, NEVER writes to card_vault.
    if (action === "scan_photo") {
      const base64 = typeof body.imageBase64 === "string" ? body.imageBase64 : "";
      if (!base64) return res.status(400).json({ ok: false, error: "Photo data is required." });
      const photo = Buffer.from(base64, "base64");
      if (!photo.length || photo.length > MAX_FILE_BYTES) {
        return res.status(413).json({ ok: false, error: "Photo must be under 25 MB." });
      }
      const sniffed = sniffImageMediaType(photo);
      if (!sniffed) return res.status(415).json({ ok: false, error: "Use a JPEG, PNG, or WebP photo." });

      const result = await processOfferPhoto({
        fileName: String(body.fileName || "photo.jpg"),
        photo,
        mediaType: sniffed.mediaType,
        extension: sniffed.extension,
        single: body.single === true,
        maxGapPercent: body.maxGapPercent ?? null,
        deps: {
          countCards: (input: any) => countCards({ ...input, generateText }),
          detectCards,
          readCards: (crops: Buffer[]) => readCards({ crops, generateText }),
          readNumbers: (strips: Buffer[]) => readNumbers({ strips, generateText }),
          numberStrip,
          comparePictures,
          catalog: sharedCatalog,
        },
      });

      return res.status(200).json({ ok: true, result });
    }

    // 3. MATCH_CARDS: resolves a chunk of list items (or one manually added card) against TCGdex + TCGCSV.
    if (action === "match_cards") {
      const items = Array.isArray(body.items) ? body.items.slice(0, 25) : [];
      if (!items.length) return res.status(400).json({ ok: false, error: "No cards to match." });
      const matched = [];
      for (const item of items) {
        matched.push(await matchListItemToCatalog(item, {
          catalog: sharedCatalog,
          maxGapPercent: body.maxGapPercent ?? null,
        }));
      }
      return res.status(200).json({ ok: true, items: matched });
    }

    return res.status(400).json({ ok: false, error: `Unknown intake action: ${action}` });
  } catch (err: any) {
    console.error("[card-intel/buy-offer-intake] failed:", err?.message);
    return res.status(500).json({ ok: false, error: "Could not process that drop right now." });
  }
}

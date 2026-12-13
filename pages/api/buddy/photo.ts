// pages/api/buddy/photo.ts
// POST { imageBase64, mediaType, cost? } -> { reply, kind, title, fields, tiers?, draft, listing? }
// Reads a photo dropped in the buddy chat and drafts a complete listing for it:
// price from verified sold comps held above the owner's saved margin floor,
// item specifics from what the model could see, and per-channel drafts. Nothing
// is saved or posted here; one Approve in the chat does that via /api/buddy/confirm.
import type { NextApiRequest, NextApiResponse } from "next";
import { extractJson, generateText } from "../../../lib/assistant/providerRouter";
import { loungeAllowsPaid } from "../../../lib/buddy/lessons";
import { buildCrossListDrafts } from "../../../lib/crossListEngine/adaptListing";
import { fetchSoldComps } from "../../../lib/compsIntelligence";

const { requireSession } = require("../../../lib/requireSession");
const { readPhoto, completeListing } = require("../../../lib/buddy/photo");
const { validMargin } = require("../../../lib/buddy/repricing");

export const config = { api: { bodyParser: { sizeLimit: "8mb" } }, maxDuration: 180 };

const MAX_BYTES = 6 * 1024 * 1024;
const MIMES = ["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"];

/** The caller's saved minimum margin, or null when none is configured. */
async function savedMargin(tenantId: string): Promise<number | null> {
  try {
    const { createClient } = require("@supabase/supabase-js");
    const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
    const { data, error } = await db.from("pricing_settings").select("margin_pct").eq("tenant_id", tenantId).maybeSingle();
    if (error) return null;
    const pct = data ? Number(data.margin_pct) : null;
    return validMargin(pct) ? pct : null;
  } catch {
    return null;
  }
}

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
  // A blank cost stays null; Number(null) is 0 and would fake a zero-cost floor.
  const cost = req.body?.cost == null || req.body.cost === "" ? null : Number(req.body.cost);
  try {
    const allowPaid = await loungeAllowsPaid();
    const out = await readPhoto({ bytes, mime, generateTextImpl: generateText, providerOptions: { allowPaid, validateText: (text: string) => extractJson(text) } });
    if (out.ok && out.draft) {
      const marginPct = await savedMargin(session.tenantId);
      let comps: any = null;
      try {
        comps = await fetchSoldComps({ query: out.title, source: "buddy_photo_listing", stage: "photo_listing" });
      } catch {
        comps = null; // Never invent a price when comps are unavailable.
      }
      const listing = completeListing({ draft: out.draft, fields: out.fields || {}, comps, marginPct, cost: cost != null && Number.isFinite(cost) && cost >= 0 ? cost : null });
      if (listing.price != null) {
        listing.channelDrafts = buildCrossListDrafts(listing.crossListInput);
      }
      delete listing.crossListInput;
      out.listing = listing;
      if (listing.price != null) {
        out.reply = `${out.reply}\nListing draft ready: $${Number(listing.price).toFixed(2)} (${listing.reason}) Every-channel drafts are on the card; one Approve saves it and posts.`;
      } else {
        out.reply = `${out.reply}\n${listing.reason}`;
      }
    }
    return res.status(out.ok ? 200 : 503).json(out);
  } catch (error: unknown) {
    console.error("[buddy/photo]", error instanceof Error ? error.message : error);
    return res.status(502).json({ ok: false, error: "I couldn't read that photo just now. Try again." });
  }
}

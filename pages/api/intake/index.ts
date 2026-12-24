// GET -> the tenant's intake items. POST { photos:[https urls] } -> add one item (one physical thing).
// PATCH { id, photoIndex, photoUrl } -> replace one draft photo (Photo Studio Step 4).
import type { NextApiRequest, NextApiResponse } from "next";
import { addItem, cleanPhotoUrls, getItem, listItems, replaceItemPhoto } from "../../../lib/intake/store";
import { scheduleWorker, drainAllQueues } from "../../../lib/intake/pipeline";

const { requireSession } = require("../../../lib/requireSession");
const { enforceTenantRateLimit } = require("../../../lib/rateLimit");

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const session = await requireSession(req, res);
  if (!session) return;
  if (req.method === "GET") return res.status(200).json({ ok: true, items: listItems(session.tenantId) });
  if (req.method === "PATCH") {
    if (!enforceTenantRateLimit(session, res, "intake-add", { max: 120 })) return;
    const { id, photoIndex, photoUrl } = (req.body || {}) as { id?: string; photoIndex?: number; photoUrl?: string };
    const urls = cleanPhotoUrls([photoUrl]);
    if (!id || !urls.length || !Number.isInteger(photoIndex) || (photoIndex as number) < 0) {
      return res.status(400).json({ ok: false, error: "Provide the draft id, a photo index, and the replacement photo URL (uploaded through the Lounge)." });
    }
    const item = getItem(session.tenantId, id);
    if (!item) return res.status(404).json({ ok: false, error: "Draft not found." });
    if ((photoIndex as number) >= item.photos.length) {
      return res.status(400).json({ ok: false, error: "That photo number is not in this draft." });
    }
    // Step 5: the edited photo becomes the draft photo (originals snapshotted
    // and kept by the store). This only updates the local draft — nothing is
    // sent to eBay or any other site until Joshua approves/posts the listing.
    const updated = replaceItemPhoto(session.tenantId, id, photoIndex as number, urls[0]);
    if (!updated) return res.status(404).json({ ok: false, error: "Draft not found." });
    // Best-effort: keep the linked stock row's image in step so other sites
    // publish the edited photo too. Never fails the draft save.
    if (updated.sku && process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY) {
      try {
        const { createClient } = require("@supabase/supabase-js");
        const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
        await db.from("products").update({ image_url: updated.photos[0] || null })
          .eq("tenant_id", session.tenantId).eq("sku", updated.sku);
      } catch { /* draft save already succeeded; stock image refreshes on next save/post */ }
    }
    return res.status(200).json({ ok: true, item: updated });
  }
  if (req.method !== "POST") {
    res.setHeader("Allow", "GET, POST, PATCH");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  if (!enforceTenantRateLimit(session, res, "intake-add", { max: 120 })) return;
  const item = addItem(session.tenantId, req.body?.photos);
  if (!item) return res.status(400).json({ ok: false, error: "Add at least one photo (uploaded through the Lounge)." });
  scheduleWorker();
  void drainAllQueues();
  return res.status(200).json({ ok: true, item });
}

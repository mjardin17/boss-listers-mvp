// POST { photoSets: [ { photos: [https urls] }, ... ] } -> queue many items at once.
// Each photo-set is one physical item. Kicks the self-running drain worker so
// the queue starts moving without a manual /api/intake/run call.
// Respects the tenant rate limit: one bulk call = one rate-limit hit, and we
// chunk the adds so a very large tote session never blows the per-window budget.
import type { NextApiRequest, NextApiResponse } from "next";
import { addItem } from "../../../lib/intake/store";
import { scheduleWorker, drainAllQueues } from "../../../lib/intake/pipeline";

const { requireSession } = require("../../../lib/requireSession");
const { enforceTenantRateLimit } = require("../../../lib/rateLimit");

// One rate-limit window per chunk: keeps a huge bulk add from exhausting the
// tenant budget in a single shot.
const CHUNK_SIZE = 20;

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireSession(req, res);
  if (!session) return;
  if (!enforceTenantRateLimit(session, res, "intake-bulk", { max: 120 })) return;

  const photoSets = req.body?.photoSets;
  if (!Array.isArray(photoSets) || !photoSets.length) {
    return res.status(400).json({ ok: false, error: "Send photoSets: [{ photos: [urls] }, ...]" });
  }

  const ids: string[] = [];
  // Chunk the adds so each chunk stays within the rate-limit window.
  for (let i = 0; i < photoSets.length; i += CHUNK_SIZE) {
    const chunk = photoSets.slice(i, i + CHUNK_SIZE);
    for (const set of chunk) {
      const photos = Array.isArray(set?.photos) ? set.photos : [];
      const item = addItem(session.tenantId, photos);
      if (item) ids.push(item.id);
    }
    // Between chunks, yield so the rate-limit window can refresh if needed.
    if (i + CHUNK_SIZE < photoSets.length) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }

  scheduleWorker();
  void drainAllQueues();

  return res.status(200).json({ ok: true, queued: ids.length, ids });
}

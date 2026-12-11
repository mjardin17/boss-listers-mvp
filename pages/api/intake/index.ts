// GET -> the tenant's intake items. POST { photos:[https urls] } -> add one item (one physical thing).
import type { NextApiRequest, NextApiResponse } from "next";
import { cleanBatchId, cleanDisposition, cleanMode } from "../../../lib/intake/batchPlan";
import { addItem, listItems } from "../../../lib/intake/store";

const { requireSession } = require("../../../lib/requireSession");
const { enforceTenantRateLimit } = require("../../../lib/rateLimit");

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const session = await requireSession(req, res);
  if (!session) return;
  if (req.method === "GET") return res.status(200).json({ ok: true, items: listItems(session.tenantId) });
  if (req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  if (!enforceTenantRateLimit(session, res, "intake-add", { max: 120 })) return;
  const mode = cleanMode(req.body?.mode);
  const item = addItem(session.tenantId, req.body?.photos, new Date(), {
    mode,
    disposition: cleanDisposition(req.body?.disposition, mode),
    batchId: cleanBatchId(req.body?.batchId),
  });
  if (!item) return res.status(400).json({ ok: false, error: "Add at least one photo (uploaded through the Lounge)." });
  return res.status(200).json({ ok: true, item });
}

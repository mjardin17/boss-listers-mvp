// GET -> the tenant's intake items. POST { photos:[https urls] } -> add one item (one physical thing).
import type { NextApiRequest, NextApiResponse } from "next";
import { addItem, listItems } from "../../../lib/intake/store";
import { scheduleWorker, drainAllQueues } from "../../../lib/intake/pipeline";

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
  const item = addItem(session.tenantId, req.body?.photos);
  if (!item) return res.status(400).json({ ok: false, error: "Add at least one photo (uploaded through the Lounge)." });
  scheduleWorker();
  void drainAllQueues();
  return res.status(200).json({ ok: true, item });
}

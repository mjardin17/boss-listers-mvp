// GET ?id= -> what eBay would show for one APPROVED draft, and what would make eBay refuse it.
// Read-only: it reads eBay's category rules and the seller's own policies. Nothing is created,
// changed or posted, on eBay or on any other site.
import type { NextApiRequest, NextApiResponse } from "next";
import { getItem } from "../../../lib/intake/store";
import { dryRunEbayDraft } from "../../../lib/intake/ebayDraft";

const { requireSession } = require("../../../lib/requireSession");

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireSession(req, res);
  if (!session) return;
  res.setHeader("Cache-Control", "private, no-store, max-age=0");
  const item = getItem(session.tenantId, String(req.query.id || ""));
  if (!item) return res.status(404).json({ ok: false, error: "No such draft." });
  if (item.status !== "approved") return res.status(409).json({ ok: false, error: "Approve this draft first." });
  const { ok: ready, problems, notes, show } = await dryRunEbayDraft(item);
  return res.status(200).json({ ok: true, preview: { ready, problems, notes, show } });
}

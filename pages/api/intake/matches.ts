// GET ?id= -> live eBay listings that look like this draft (seller, price, title).
// POST { id, title, category } -> start the draft from the match Joshua picked: it takes the
// match's title and category only. Never their photos or words; the draft keeps his photos.
import type { NextApiRequest, NextApiResponse } from "next";
import { getItem, updateItem, withLog } from "../../../lib/intake/store";

const { requireSession } = require("../../../lib/requireSession");
const { ebayMatches } = require("../../../lib/itemPriceSearch");

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const session = await requireSession(req, res);
  if (!session) return;
  if (req.method === "GET") {
    const item = getItem(session.tenantId, String(req.query.id || ""));
    if (!item) return res.status(404).json({ ok: false, error: "No such draft." });
    const matches = await ebayMatches(String(req.query.q || item.draft.title || ""));
    return res.status(200).json({ ok: true, matches });
  }
  if (req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const id = String(req.body?.id || "");
  const title = String(req.body?.title || "").trim().slice(0, 80);
  const category = String(req.body?.category || "").trim().slice(0, 120);
  if (!getItem(session.tenantId, id)) return res.status(404).json({ ok: false, error: "No such draft." });
  if (!title) return res.status(400).json({ ok: false, error: "Pick a match first." });
  const next = updateItem(session.tenantId, id, (cur) => ({
    draft: { ...cur.draft, title, category: category || cur.draft.category || null },
    log: withLog(cur, "Josh", `Started from an eBay match: ${title}`),
  }));
  return res.status(200).json({ ok: true, item: next });
}

// GET ?id= -> live eBay listings that look like this draft (seller, price, title).
// POST { id, itemId, match } -> start the draft from the match Joshua picked: it takes the
// listing setup: title, category, condition, item specifics. Never their photos or description.
import type { NextApiRequest, NextApiResponse } from "next";
import { getItem, updateItem, withLog } from "../../../lib/intake/store";

const { requireSession } = require("../../../lib/requireSession");
const { ebayMatches, ebayItemSetup } = require("../../../lib/itemPriceSearch");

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
  const itemId = String(req.body?.itemId || "");
  const picked = req.body?.match || {};
  if (!getItem(session.tenantId, id)) return res.status(404).json({ ok: false, error: "No such draft." });
  const setup = await ebayItemSetup(itemId);
  const title = String(setup?.title || picked.title || "").trim().slice(0, 80);
  if (!title) return res.status(400).json({ ok: false, error: "Pick a match first." });
  const specifics: Record<string, string> = setup?.specifics || {};
  const facts = Object.entries(specifics).map(([k, v]) => `${k}: ${v}`).join("\n");
  const next = updateItem(session.tenantId, id, (cur) => {
    const base = String(cur.draft.description || "").split("\n\nItem details:")[0];
    return {
      draft: {
        ...cur.draft,
        title,
        category: setup?.category || String(picked.category || "") || cur.draft.category || null,
        ebayCategoryId: setup?.categoryId || String(picked.categoryId || "") || cur.draft.ebayCategoryId || null,
        condition: setup?.condition ? setup.condition.toLowerCase() : cur.draft.condition,
        brand: setup?.brand || cur.draft.brand || null,
        specifics,
        startedFrom: String(picked.url || "") || null,
        description: facts ? `${base}\n\nItem details:\n${facts}` : base,
      },
      log: withLog(cur, "Josh", `Started from an eBay listing: ${title}`),
    };
  });
  return res.status(200).json({ ok: true, item: next, copied: Object.keys(specifics).length });
}

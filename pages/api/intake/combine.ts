// POST { ids: string[] } -> puts the chosen Lounge drafts into ONE variation listing draft.
// Nothing is posted; the listing still needs approval on /stock.
import type { NextApiRequest, NextApiResponse } from "next";
import { combineItems } from "../../../lib/intake/combine";

const { requireSession } = require("../../../lib/requireSession");

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireSession(req, res);
  if (!session) return;
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(String) : [];
  const out = combineItems(session.tenantId, ids, { auto: req.body?.auto === true, autoGroup: req.body?.autoGroup === true, handGrouped: req.body?.handGrouped });
  return res.status(out.ok ? 200 : 422).json(out);
}

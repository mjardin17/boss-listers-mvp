// GET  -> how many approved cars could be combined into one variation listing.
// POST -> combine them into one variation draft (nothing is posted; it needs approval on /stock).
import type { NextApiRequest, NextApiResponse } from "next";
import { combinableCars, combineCars } from "../../../lib/intake/combine";

const { requireSession } = require("../../../lib/requireSession");

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const session = await requireSession(req, res);
  if (!session) return;
  if (req.method === "GET") {
    return res.status(200).json({ ok: true, count: combinableCars(session.tenantId).length });
  }
  if (req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const draft = combineCars(session.tenantId);
  if (!draft) return res.status(200).json({ ok: false, error: "No approved cars to combine." });
  return res.status(200).json({ ok: true, draft });
}

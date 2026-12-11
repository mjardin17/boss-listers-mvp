// GET -> authenticated snapshot of the existing tenant-scoped intake queue for Command.
import type { NextApiRequest, NextApiResponse } from "next";
import { listItems } from "../../../lib/intake/store";
import { loungeSummary } from "../../../lib/buddy/lounge";

const { requireSession } = require("../../../lib/requireSession");

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireSession(req, res);
  if (!session) return;
  const summary = loungeSummary(listItems(session.tenantId));
  return res.status(200).json({ ok: true, summary });
}

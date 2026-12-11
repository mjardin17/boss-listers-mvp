// GET ?since=<epoch ms> -> new Lounge milestones for the Buddy chat.
import type { NextApiRequest, NextApiResponse } from "next";
import { listItems } from "../../../lib/intake/store";
import { loungeUpdates } from "../../../lib/buddy/lounge";

const { requireSession } = require("../../../lib/requireSession");

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireSession(req, res);
  if (!session) return;
  const requested = Number(req.query.since);
  const now = Date.now();
  const since = Number.isFinite(requested) && requested > 0 ? Math.min(requested, now) : now;
  return res.status(200).json({ ok: true, updates: loungeUpdates(listItems(session.tenantId), since), now });
}

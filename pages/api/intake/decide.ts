// POST { id, action:"approve"|"reject"|"retry" }
// approve on a finished item marks it approved (the draft already exists, nothing goes live);
// approve on an item the buddy was unsure about sends it back through the bosses.
import type { NextApiRequest, NextApiResponse } from "next";
import { getItem, updateItem, withLog } from "../../../lib/intake/store";

const { requireSession } = require("../../../lib/requireSession");

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireSession(req, res);
  if (!session) return;
  const id = String(req.body?.id || "");
  const action = String(req.body?.action || "");
  const item = getItem(session.tenantId, id);
  if (!item) return res.status(404).json({ ok: false, error: "No such item." });
  if (!["approve", "reject", "retry"].includes(action)) return res.status(400).json({ ok: false, error: "Unknown action." });
  const next = updateItem(session.tenantId, id, (cur) => {
    if (action === "reject") return { status: "rejected", log: withLog(cur, "Josh", "Rejected.") };
    if (action === "retry" || cur.stage !== "review") return { status: "queued", error: null, log: withLog(cur, "Josh", action === "retry" ? "Asked the bosses to try again." : "OK'd it, sent back through the bosses.") };
    return { status: "approved", log: withLog(cur, "Josh", "Approved. Draft stays off until you post it.") };
  });
  const { postLoungeActivity } = require("../../../lib/buddy/loungeActivity");
  void postLoungeActivity({
    source: "bosslisters-intake",
    kind: "listing_approval",
    title: `Listing ${action}: ${next?.draft?.title || item.draft?.title || id}`,
    text: `Intake item ${id} marked ${next?.status || action} by Josh (draft stays off until posted).`,
    outcome: action === "reject" ? "unknown" : "worked",
    link: "/intake",
  });
  return res.status(200).json({ ok: true, item: next });
}

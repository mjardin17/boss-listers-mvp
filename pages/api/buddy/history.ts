// pages/api/buddy/history.ts
// The saved Buddy conversation for the signed-in tenant.
// GET ?rev=N            -> { epoch, rev, messages, cards } or { unchanged: true }
// POST { epoch, messages, cards } -> adds or updates items by id
// DELETE                -> clears the conversation
import type { NextApiRequest, NextApiResponse } from "next";

const { requireSession } = require("../../../lib/requireSession");
const { loadChat, saveItems, clearChat } = require("../../../lib/buddy/chatStore");
const { checkTasks } = require("../../../lib/buddy/loungeTasks");
export const config = { api: { bodyParser: { sizeLimit: "2mb" } } };

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (!["GET", "POST", "DELETE"].includes(req.method || "")) {
    res.setHeader("Allow", "GET, POST, DELETE");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireSession(req, res);
  if (!session) return;
  res.setHeader("Cache-Control", "no-store");
  try {
    if (req.method === "DELETE") return res.status(200).json({ ok: true, ...clearChat(session.tenantId) });
    if (req.method === "POST") {
      const { epoch, messages, cards } = req.body || {};
      return res.status(200).json({ ok: true, ...saveItems(session.tenantId, { epoch: String(epoch || ""), messages: Array.isArray(messages) ? messages : [], cards: Array.isArray(cards) ? cards : [] }) });
    }
    // Runs beside the answer, so a slow Lounge never holds up the chat. What it
    // finds is there the next time the phone looks, a few seconds later.
    void checkTasks(session.tenantId).catch((error: any) => console.error("[buddy-history] Lounge check:", error?.message));
    const chat = loadChat(session.tenantId);
    if (String(req.query.rev || "") === `${chat.epoch}:${chat.rev}`) return res.status(200).json({ ok: true, unchanged: true });
    return res.status(200).json({ ok: true, ...chat });
  } catch (error: any) {
    console.error("[buddy-history]", error?.message);
    return res.status(500).json({ ok: false, error: "The saved chat could not be read or written on the BossListers PC. Check that its data folder is writable." });
  }
}

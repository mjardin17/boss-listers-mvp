// pages/api/buddy/messages.js
// GET -> the buyer-reply drafts waiting for a tap, with buyer names (this is
// the owner's own screen). Sending still goes through the existing decision
// route, which requires the approve/send confirmations; nothing here sends.
const { requireOwnerSession } = require("../../../lib/requireSession");
const { loadMessagesFeed } = require("../../../lib/assistant/messagesFeed");
export const config = { maxDuration: 120 };
export default async function handler(req, res) {
  if (req.method !== "GET") return res.status(405).end();
  const owner = await requireOwnerSession(req, res);
  if (!owner) return;
  res.setHeader("Cache-Control", "no-store");
  try {
    const feed = await loadMessagesFeed();
    return res.json({
      ok: true,
      messages: { items: feed.items, total: feed.total, storeErrors: feed.storeErrors },
    });
  } catch {
    return res.status(503).json({ ok: false, error: "The inbox could not be read right now." });
  }
}

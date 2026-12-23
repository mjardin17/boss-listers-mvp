// pages/api/creator-publish-queue.js
// Joshua's own control over the Publish MCP queue (owner session only).
// This is the ONLY place the approval flag is set — MCP agents can never
// approve. Actions: list | approve | unapprove | run.
// "run" executes an approved item through the real paths (Shelfline hand-off
// for YouTube; other sites stay behind their own poster confirm gates).

const { requireOwnerSession } = require("../../lib/requireSession");
const store = require("../../lib/publishMcp/store");
const { executeApprovedItem } = require("../../lib/publishMcp/tools");
const { postLoungeActivity } = require("../../lib/buddy/loungeActivity");

export const config = { api: { bodyParser: { sizeLimit: "200kb" } } };

export default async function handler(req, res) {
  if (req.method !== "GET" && req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireOwnerSession(req, res);
  if (!session) return undefined;
  res.setHeader("Cache-Control", "private, no-store, max-age=0");

  try {
    if (req.method === "GET") {
      const items = await store.listItems({ limit: 100 });
      return res.status(200).json({
        ok: true,
        items,
        note: "Items run only when their approval flag is set — and only you can set it.",
      });
    }

    const body = req.body || {};
    const action = String(body.action || "");
    const itemId = String(body.itemId || "");
    if (action !== "list" && !itemId) {
      return res.status(400).json({ ok: false, error: "itemId is required" });
    }

    if (action === "approve") {
      const item = await store.approveItem(itemId, { approved: true, by: "joshua" });
      if (!item) return res.status(404).json({ ok: false, error: "No such queue item" });
      await postLoungeActivity({ source: "bosslisters", kind: "publish_queue", title: "Joshua approved a queue item", text: item.title, outcome: "worked" });
      return res.status(200).json({ ok: true, item, note: "Approved. It runs when you tap Run (or at its scheduled time). Agents still cannot publish." });
    }
    if (action === "unapprove") {
      const item = await store.approveItem(itemId, { approved: false, by: "joshua" });
      if (!item) return res.status(404).json({ ok: false, error: "No such queue item" });
      return res.status(200).json({ ok: true, item, note: "Approval removed. The item is a draft again." });
    }
    if (action === "run") {
      const item = await store.getItem(itemId);
      if (!item) return res.status(404).json({ ok: false, error: "No such queue item" });
      if (item.approved !== true) {
        return res.status(400).json({ ok: false, error: "Approve the item first — nothing runs without your flag." });
      }
      const exec = await executeApprovedItem(item);
      await postLoungeActivity({
        source: "bosslisters",
        kind: "publish_queue",
        title: "Joshua ran an approved queue item",
        text: `${item.title}: ${exec.results.map((r) => `${r.site} ${r.ok ? "sent" : r.queued ? "queued for poster flow" : "blocked"}`).join("; ")}`,
        outcome: exec.anyPublished ? "worked" : "unknown",
      });
      return res.status(200).json({ ok: true, item: exec.item, results: exec.results, note: "YouTube went through Shelfline if it was configured; other sites are ready for their poster flows with their own live confirm." });
    }
    return res.status(400).json({ ok: false, error: "Unknown action" });
  } catch (err) {
    console.error("[creator-publish-queue]", err.message);
    return res.status(500).json({ ok: false, error: "Could not do that right now." });
  }
}

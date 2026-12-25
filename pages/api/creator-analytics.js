// pages/api/creator-analytics.js
// JOB-CREATOR-GAPS step 4: the one analytics list across all four sites.
//   GET  -> the saved local list (or an honest "nothing collected yet")
//   POST action:"run" -> read Shelfline stats + direct platform APIs where
//        connected, save the list. Owner only. Never invents numbers.

const { requireOwnerSession } = require("../../lib/requireSession");
const analytics = require("../../lib/creatorAnalytics");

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
      const store = await analytics.readStore();
      return res.status(200).json({
        ok: true,
        rows: store.rows,
        updatedAt: store.updatedAt,
        note: store.rows.length ? null : "No analytics collected yet. Tap Run read-back to pull the real numbers.",
      });
    }
    const body = req.body || {};
    if (String(body.action || "") !== "run") {
      return res.status(400).json({ ok: false, error: "Unknown action" });
    }
    const saved = await analytics.gatherAnalytics({ env: process.env, tenantId: session.tenantId });
    return res.status(200).json({
      ok: true,
      rows: saved.rows,
      updatedAt: saved.updatedAt,
      note: "Read-back done: Shelfline stats plus direct reads where connected. Blanks say exactly what is missing.",
    });
  } catch (err) {
    console.error("[creator-analytics]", err.message);
    return res.status(500).json({ ok: false, error: "The read-back could not run right now." });
  }
}

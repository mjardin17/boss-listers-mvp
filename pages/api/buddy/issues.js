// pages/api/buddy/issues.js
// GET -> the stored post-order watch list: returns, cases and negative
// feedback flagged once, with what to do and the deadline. Read-only; the
// answering happens in Seller Hub, never here.
const { requireOwnerSession } = require("../../../lib/requireSession");
const { createClient } = require("@supabase/supabase-js");
const { snapshot } = require("../../../lib/buddy/postOrderWatch");
export default async function handler(req, res) {
  if (req.method !== "GET") return res.status(405).end();
  const owner = await requireOwnerSession(req, res);
  if (!owner) return;
  res.setHeader("Cache-Control", "no-store");
  try {
    const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
    return res.json({ ok: true, issues: await snapshot(db, owner.tenantId) });
  } catch {
    return res
      .status(503)
      .json({ ok: false, error: "Apply the post-order migration to see the watch list." });
  }
}

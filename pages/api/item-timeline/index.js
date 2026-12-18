// GET /api/item-timeline?sku=... — tenant-scoped Item Follower timeline.
const { requireSession } = require("../../../lib/requireSession");
const { enforceTenantRateLimit } = require("../../../lib/rateLimit");
const { listItemFollowers } = require("../../../lib/supabaseInventory");
const { publicFollower } = require("../../../lib/itemFollower");

export default async function handler(req, res) {
  if (req.method !== "GET") { res.setHeader("Allow", "GET"); return res.status(405).json({ ok: false, error: "Method not allowed" }); }
  const session = await requireSession(req, res);
  if (!session) return;
  if (!enforceTenantRateLimit(session, res, "item-timeline", { max: 60 })) return;
  const rawSku = typeof req.query.sku === "string" ? req.query.sku.trim() : "";
  try {
    const rows = await listItemFollowers(session.tenantId, { sku: rawSku || undefined, limit: 500 });
    return res.status(200).json({ ok: true, items: rows.map(publicFollower) });
  } catch (error) {
    console.error("[api/item-timeline]", error.message);
    return res.status(error.statusCode || 500).json({ ok: false, error: "Could not load the item timeline. Apply the Item Follower migration if it has not been applied." });
  }
}

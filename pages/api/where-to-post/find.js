// POST /api/where-to-post/find — THE GROUP FINDER, live.
// Body: { item: { type, title?, brand?, set?, character?, franchise? }, refresh?: boolean }
// Searches each source its terms allow (see lib/whereToPost/termsStatus.js),
// caches 7 days per product type, refresh: true re-searches. Read-only:
// no logins, no joins, no posts — it returns ranked candidates with proof.

const { requireSession } = require("../../../lib/requireSession");
const { findCommunities } = require("../../../lib/whereToPost/finder");
const { PRODUCT_TYPES } = require("../../../lib/whereToPost/seed");

export const config = { api: { bodyParser: { sizeLimit: "1mb" } } };

const VALID_TYPES = new Set(PRODUCT_TYPES.map((p) => p.id));

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireSession(req, res);
  if (!session) return undefined;

  res.setHeader("Cache-Control", "private, no-store, max-age=0");

  try {
    const body = req.body || {};
    const rawType = String(body.item?.type || body.type || "other").trim();
    const type = VALID_TYPES.has(rawType) ? rawType : "other";
    const item = {
      type,
      title: String(body.item?.title || body.title || "").slice(0, 300),
      brand: String(body.item?.brand || body.brand || "").slice(0, 120),
      set: String(body.item?.set || body.set || "").slice(0, 120),
      character: String(body.item?.character || body.character || "").slice(0, 120),
      franchise: String(body.item?.franchise || body.franchise || "").slice(0, 120),
      typeLabel: PRODUCT_TYPES.find((p) => p.id === type)?.label || type,
    };
    const refresh = body.refresh === true;

    const result = await findCommunities(item, { refresh, env: process.env });
    return res.status(200).json({ ok: true, ...result });
  } catch (err) {
    console.error("[where-to-post/find]", err);
    return res.status(500).json({ ok: false, error: "Group finder failed" });
  }
}

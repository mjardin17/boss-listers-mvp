// GET /api/inventory/new-ebay-listings — EBAY FIRST step 1.
// The eBay listings the scheduled inventory sync picked up for the first
// time (recorded once in new_ebay_listings), newest first, with the
// step-2 carry-over report for each. Read-only; nothing posts from here.

const { requireSession } = require("../../../lib/requireSession");
const { enforceTenantRateLimit } = require("../../../lib/rateLimit");
const { listNewEbayListings } = require("../../../lib/newEbayListings");

export const config = { api: { bodyParser: { sizeLimit: "1mb" } } };

export default async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireSession(req, res);
  if (!session) return undefined;
  if (!enforceTenantRateLimit(session, res, "new-ebay-listings", { max: 60 })) return undefined;

  res.setHeader("Cache-Control", "private, no-store, max-age=0");
  try {
    const limit = Number(req.query.limit || 25);
    const products = await listNewEbayListings(session.tenantId, { limit });
    return res.status(200).json({ ok: true, newListings: products });
  } catch (error) {
    console.error("[new-ebay-listings]", error.message);
    return res.status(200).json({ ok: true, newListings: [], unavailable: true });
  }
}

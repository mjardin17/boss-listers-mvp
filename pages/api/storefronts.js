// pages/api/storefronts.js
// GET → one overview of every storefront the owner runs.
//   eBay: active and draft offers from the eBay API; sold orders need the order-read permission.
//   Facebook Page and Instagram: connection check plus the most recent posts.
//   Website, Etsy, Amazon: link or status only (not checked here). Shopify is retired.
// Auth: owner session required. Read-only; nothing is published or changed here.
const { requireOwnerSession } = require("../../lib/requireSession");
const { readAllStorefronts } = require("../../lib/storefrontsAll");

export default async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireOwnerSession(req, res);
  if (!session) return;
  return res.status(200).json({ ok: true, storefronts: await readAllStorefronts() });
}

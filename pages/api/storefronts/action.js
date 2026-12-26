// pages/api/storefronts/action.js
// POST -> change one eBay offer. Owner session only (spends the shared eBay account).
//   body: { action: "publish" | "end", offerId, confirm }
//   publish: confirm must be "PUBLISH_LIVE"   end: confirm must be "END_LISTING"
// Shared core lives in lib/storefrontAction.js (also used by the Buddy
// confirm-card action storefront_offer_action).

const { requireOwnerSession } = require("../../../lib/requireSession");
const { actOnEbayOffer, PHRASES } = require("../../../lib/storefrontAction");

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireOwnerSession(req, res);
  if (!session) return;

  const { action, offerId, confirm } = req.body || {};
  if (!PHRASES[action]) return res.status(400).json({ ok: false, error: "Unknown action" });
  if (!/^\d{6,20}$/.test(String(offerId || ""))) return res.status(400).json({ ok: false, error: "Bad offer id" });
  if (confirm !== PHRASES[action]) return res.status(400).json({ ok: false, error: `Type ${PHRASES[action]} to confirm` });

  const out = await actOnEbayOffer({ action, offerId, confirm });
  return res.status(out.status).json(out.json);
}

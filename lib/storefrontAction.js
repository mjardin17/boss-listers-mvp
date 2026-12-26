// lib/storefrontAction.js
// Shared core for POST /api/storefronts/action and the Buddy confirm-card
// action storefront_offer_action. Changes ONE eBay offer (publish or end).
// Owner session only — this spends the shared platform eBay account. Both
// paths must pass the matching confirm phrase server-side; the Buddy never
// accepts the phrase from chat, it is implied by the Josh-approved card.

const fs = require("fs");
const path = require("path");

const PHRASES = Object.freeze({ publish: "PUBLISH_LIVE", end: "END_LISTING" });

function loadEnvLocal() {
  const file = path.join(process.cwd(), ".env.local");
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^([A-Z_]+)=(.*)$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}

function validate(action, offerId) {
  if (!PHRASES[action]) return { ok: false, status: 400, json: { ok: false, error: "Unknown action" } };
  if (!/^\d{6,20}$/.test(String(offerId || ""))) return { ok: false, status: 400, json: { ok: false, error: "Bad offer id" } };
  return { ok: true };
}

/**
 * @param {{ action: "publish" | "end", offerId: string, confirm?: string }} input
 * @returns {Promise<{ status: number, json: any }>}
 */
async function actOnEbayOffer({ action, offerId, confirm }) {
  loadEnvLocal();
  const valid = validate(action, offerId);
  if (!valid.ok) return { status: valid.status, json: valid.json };
  const id = String(offerId);
  // The page requires the seller to type the phrase. The Buddy path proves
  // the approval differently (a confirmed, claimable card), so it passes the
  // phrase server-side; an interactive caller must still match exactly.
  if (confirm !== PHRASES[action]) {
    return { status: 400, json: { ok: false, error: `Type ${PHRASES[action]} to confirm` } };
  }

  try {
    const { EbayConnector } = require("./channels/apiConnectors");
    const { checkBlockedItem } = require("./blockedItems");
    const c = new EbayConnector();
    const ownerTenant = process.env.PLATFORM_OWNER_TENANT_ID;
    const tok = await c._getAccessToken(ownerTenant);
    const base = EbayConnector.apiBase();
    const h = {
      Authorization: `Bearer ${tok}`,
      Accept: "application/json",
      "Content-Type": "application/json",
      "Accept-Language": "en-US",
      "Content-Language": "en-US",
    };
    // Refuse changing or publishing a permanently blocked item.
    const offerRes = await fetch(`${base}/sell/inventory/v1/offer/${id}`, { method: "GET", headers: h });
    if (offerRes.ok) {
      const offerBody = await offerRes.json().catch(() => null);
      const itemRes = offerBody?.sku
        ? await fetch(`${base}/sell/inventory/v1/inventory_item/${encodeURIComponent(offerBody.sku)}`, { method: "GET", headers: h })
        : null;
      const itemBody = itemRes && itemRes.ok ? await itemRes.json().catch(() => null) : null;
      const blocked = checkBlockedItem({ offer: offerBody, item: itemBody });
      if (blocked.blocked) {
        return { status: 403, json: { ok: false, code: "blocked_item", error: blocked.reason } };
      }
    }
    const url = `${base}/sell/inventory/v1/offer/${id}/${action === "publish" ? "publish" : "withdraw"}`;
    const r = await fetch(url, { method: "POST", headers: h });
    const body = await r.json().catch(() => ({}));
    if (r.status >= 300) {
      return { status: 502, json: { ok: false, error: body.errors?.[0]?.message || `eBay returned ${r.status}` } };
    }
    return { status: 200, json: { ok: true, action, offerId: id, listingId: body.listingId || null } };
  } catch (err) {
    console.error("[storefrontAction]", err.message);
    return { status: 500, json: { ok: false, error: "eBay action failed" } };
  }
}

module.exports = { actOnEbayOffer, validate, PHRASES };

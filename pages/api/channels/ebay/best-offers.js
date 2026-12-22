// GET reads pending Best Offers and verified market/cost context. POST applies
// exactly one owner-confirmed RespondToBestOffer decision after re-reading it.
const { requireSession } = require("../../../../lib/requireSession");
const { EbayInventoryFetcher } = require("../../../../lib/ebayInventoryFetcher");
const { fetchSoldComps } = require("../../../../lib/compsIntelligence");
const { listStock } = require("../../../../lib/supabaseInventory");
const {
  fetchEbayItemDetails,
  fetchOpenBestOffers,
  isExplicitlyConfirmed,
  respondToBestOffer,
  suggestCounter,
} = require("../../../../lib/ebayBestOffers");

const MAX_DISPLAY = 30;
const str = (value) => String(value == null ? "" : value).trim();

async function getTenantOffers(session, requestedItemIds = null) {
  const fetcher = new EbayInventoryFetcher();
  const token = await fetcher.connector._getAccessToken(session.tenantId);
  const listings = requestedItemIds
    ? null
    : await fetcher.fetchAllListings(session.tenantId, { limit: 100, details: false });
  const itemIds = requestedItemIds || (listings || []).map((item) => str(item.ebayListingId || item.ebay_listing_id)).filter((id) => /^\d{6,20}$/.test(id));
  const offers = await fetchOpenBestOffers({ token, itemIds });
  return { token, offers, listings };
}

async function readOffers(session) {
  const { token, offers } = await getTenantOffers(session);
  const [stockRows, details] = await Promise.all([
    listStock(session.tenantId).catch(() => []),
    Promise.all([...new Set(offers.slice(0, MAX_DISPLAY).map((o) => o.itemId))].map(async (itemId) => {
      try { return [itemId, await fetchEbayItemDetails({ itemId, token })]; }
      catch { return [itemId, null]; }
    })),
  ]);
  const stockByListing = new Map((stockRows || []).map((row) => [str(row.ebay_listing_id), row]));
  const detailsById = new Map(details);
  const compsByTitle = new Map();
  const rows = await Promise.all(offers.slice(0, MAX_DISPLAY).map(async (offer) => {
    const detail = detailsById.get(offer.itemId) || {};
    const item = stockByListing.get(offer.itemId) || null;
    const title = str(detail.title || item?.title || offer.title) || `eBay item ${offer.itemId}`;
    let soldComps = null;
    try {
      if (!compsByTitle.has(title)) compsByTitle.set(title, fetchSoldComps({ query: title, source: "buddy_live_best_offer", stage: "best_offer_counter_suggestion" }));
      soldComps = await compsByTitle.get(title);
    } catch { /* No comps is shown explicitly; never substitute an estimate. */ }
    const itemCost = Number(item?.cost);
    const listPrice = Number(detail.price ?? item?.price);
    const suggestion = suggestCounter({ soldComps, buyerOffer: offer.price, listPrice, itemCost });
    return {
      ...offer,
      title,
      listPrice: Number.isFinite(listPrice) && listPrice > 0 ? listPrice : null,
      itemCost: Number.isFinite(itemCost) && itemCost > 0 ? itemCost : null,
      soldComps: soldComps && (soldComps.count || soldComps.range?.sampleSize)
        ? { provider: soldComps.provider || "sold comps", count: Number(soldComps.count || soldComps.range?.sampleSize), low: soldComps.range?.low ?? null, median: soldComps.range?.midpoint ?? null, high: soldComps.range?.high ?? null }
        : null,
      suggestedCounter: suggestion,
    };
  }));
  return { rows, total: offers.length, truncated: offers.length > rows.length };
}

export default async function handler(req, res) {
  if (req.method !== "GET" && req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireSession(req, res);
  if (!session) return;

  if (req.method === "GET") {
    try {
      const result = await readOffers(session);
      return res.status(200).json({ ok: true, ...result });
    } catch (error) {
      return res.status(error.statusCode || 502).json({ ok: false, error: String(error?.message || "Could not read eBay Best Offers.").slice(0, 220) });
    }
  }

  const body = req.body || {};
  const offerId = str(body.bestOfferId);
  const itemId = str(body.itemId);
  const action = str(body.action).toLowerCase();
  // The first UI tap only opens a confirmation panel. No write is possible
  // until the owner taps the separate explicit “Yes, …” button.
  if (!isExplicitlyConfirmed(body)) return res.status(400).json({ ok: false, error: "Tap yes to confirm this eBay offer decision." });
  if (!offerId || !/^\d{6,20}$/.test(itemId) || !["accept", "counter", "decline"].includes(action)) {
    return res.status(400).json({ ok: false, error: "Choose a valid offer decision." });
  }

  try {
    const { token, offers } = await getTenantOffers(session, [itemId]);
    const offer = offers.find((row) => row.bestOfferId === offerId && row.itemId === itemId && row.status.toLowerCase() === "pending");
    if (!offer) return res.status(409).json({ ok: false, error: "That offer is no longer open. Refresh Best Offers." });
    const result = await respondToBestOffer({ token, offer, action, counterPrice: body.counterPrice });
    return res.status(200).json({ ok: true, message: action === "counter" ? "Your counter-offer was sent." : `The offer was ${action}ed.` });
  } catch (error) {
    return res.status(error.statusCode || 502).json({ ok: false, error: String(error?.message || "eBay could not apply that decision.").slice(0, 220) });
  }
}

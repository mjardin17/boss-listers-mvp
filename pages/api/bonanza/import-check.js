// GET /api/bonanza/import-check — read-only Bonanza booth vs eBay comparison.
// Compares Bonanza booth items against eBay listings by title + eBay item id and
// reports duplicates and missing items. Nothing writes to Bonanza or eBay.
// Guarded by the owner session because it may read the tenant's eBay listings.
const { requireOwnerSession } = require("../../../lib/requireSession");
const { compareBoothToEbay } = require("../../../lib/bonanzaImportCheck");
const { EbayInventoryFetcher } = require("../../../lib/ebayInventoryFetcher");

function bonanzaConfigured() {
  return Boolean(
    process.env.BONANZA_DEV_ID && process.env.BONANZA_CERT_ID && process.env.BONANZA_ACCESS_TOKEN
  );
}

// Best-effort read-only Bonanza booth item list via Bonapitit getBoothItems.
// Returns { items, configured, error } — never throws out of this helper.
async function fetchBonanzaBoothItems() {
  if (!bonanzaConfigured()) {
    return { items: [], configured: false, error: "bonanza_not_configured" };
  }
  try {
    const body = JSON.stringify({
      getBoothItemsRequest: {
        requesterCredentials: { bonanzleAuthToken: process.env.BONANZA_ACCESS_TOKEN },
        paginationInput: { entriesPerPage: 200, pageNumber: 1 },
      },
    });
    const res = await fetch("https://api.bonanza.com/api_requests/secure_request", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-BONANZLE-API-DEV-NAME": process.env.BONANZA_DEV_ID,
        "X-BONANZLE-API-CERT-NAME": process.env.BONANZA_CERT_ID,
      },
      body,
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) {
      return { items: [], configured: true, error: `bonanza_http_${res.status}` };
    }
    const json = await res.json().catch(() => ({}));
    const response = json.getBoothItemsResponse || json.GetBoothItemsResponse || {};
    const itemArray = response.ItemArray || response.itemArray || {};
    const raw = itemArray.Item || itemArray.item || [];
    const items = Array.isArray(raw) ? raw : [raw].filter(Boolean);
    const bonanzaItems = items.map((it) => ({
      bonanzaId: it.ItemID || it.itemId || it.id || null,
      title: it.Title || it.title || "",
      ebayItemId: it.ListingId || it.listingId || it.eBayItemID || it.ebayItemId || null,
    }));
    return { items: bonanzaItems, configured: true, error: null };
  } catch (error) {
    return { items: [], configured: true, error: error.message || "bonanza_fetch_failed" };
  }
}

export default async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireOwnerSession(req, res);
  if (!session) return;

  // eBay side (read-only): the tenant's active listings, title + eBay item id.
  let ebayItems = [];
  let ebayConfigured = false;
  let ebayError = null;
  try {
    ebayConfigured = true;
    const fetcher = new EbayInventoryFetcher();
    const result = await fetcher.fetchAllListings(session.tenantId, { limit: 200, details: false });
    ebayItems = (result.items || []).map((item) => ({
      itemId: item.ebayListingId || item.itemId || null,
      title: item.title || "",
    }));
  } catch (error) {
    ebayError = error.message || "ebay_fetch_failed";
    ebayConfigured = false;
  }

  // Bonanza side (read-only): booth items, best-effort.
  const bonanza = await fetchBonanzaBoothItems();

  const comparison = compareBoothToEbay({
    ebayItems,
    bonanzaItems: bonanza.items,
  });

  res.setHeader("Cache-Control", "no-store");
  return res.status(200).json({
    ok: true,
    ebay: { configured: ebayConfigured, count: ebayItems.length, error: ebayError },
    bonanza: {
      configured: bonanza.configured,
      count: bonanza.items.length,
      error: bonanza.error,
    },
    ...comparison,
  });
}

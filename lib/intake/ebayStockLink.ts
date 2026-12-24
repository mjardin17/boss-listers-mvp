// lib/intake/ebayStockLink.ts
// Ties a posted draft's stock row (same SKU) to its eBay listing, so the existing stock sync counts it.
// One database row changes. Nothing here runs a sync, calls eBay or touches another site.

import type { IntakeItem } from "./store";

const stock = require("../supabaseInventory");

const POSTED = 1; // a Lounge draft is one item, and ebayDraft.ts always posts a quantity of 1

/** Resolves to a note for the draft's log, or throws with a plain reason. Safe to run again. */
export async function linkDraftToStock(tenantId: string, item: IntakeItem): Promise<string> {
  const listingId = item.ebayListing!.id;
  const sku = item.sku || `IN-${item.id.slice(0, 8).toUpperCase()}`; // same SKU the draft was posted with
  // The sync works out sales from this: anything below it on eBay has sold.
  const link = { ebay_listing_id: listingId, last_ebay_quantity: POSTED };

  const row = await stock.getStockItem(tenantId, sku);
  if (!row) {
    const { title, description, condition } = item.draft;
    const made = await stock.insertStockItem({
      tenant_id: tenantId, sku, title: title || sku, description: description || title || sku,
      price: item.manualPrice ?? item.price?.suggested ?? 0, quantity: POSTED, image_url: item.photos[0] || null,
      condition: condition || "used", status: "active", source: "manual", published: false, ...link,
    });
    if (!made) throw new Error("the stock list did not save it");
    return "Added to the stock list.";
  }

  const linkedTo = row.ebay_listing_id ? String(row.ebay_listing_id) : null;
  if (linkedTo && linkedTo !== listingId) throw new Error(`stock item ${sku} is already tied to another eBay listing (${linkedTo})`);
  const counted = row.status === "active" || row.status === "out_of_stock";
  if (linkedTo && counted) return "Already in the stock list."; // the count is the sync's now

  // Never raised: a lower count means it sold somewhere already. A higher one would make the sync
  // hold the item instead of counting its eBay sales, so it comes down to what eBay has.
  const before = Number(row.quantity) || 0;
  const quantity = Math.min(before, POSTED);
  const saved = await stock.updateStockItem(tenantId, sku, { ...link, quantity, status: quantity ? "active" : "out_of_stock" }, row.updated_at);
  if (!saved) throw new Error("the stock item changed at the same moment");
  if (before > POSTED) return `In the stock list. Its count was ${before}; it is now ${POSTED}, to match eBay.`;
  return quantity ? "In the stock list." : "In the stock list with 0 left, but eBay is offering 1. Check that listing.";
}

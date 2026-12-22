/**
 * New-listing step of the 15-minute inventory sync: anything live on eBay that BossListers has
 * never saved becomes a product, through the same import the "Sync eBay" button uses
 * (InventorySyncService). It only ever adds. A listing that might already be saved under another
 * row is held and reported, because a wrong guess would split one item into two stock counts.
 */

const sameTitle = (title) => String(title || "").toLowerCase().replace(/\s+/g, " ").trim();

/**
 * @param {{ listings: object[], products: object[] }} input
 *   listings: live eBay listings from EbayInventoryFetcher; products: every saved row, any status.
 * @returns {{ add: object[], held: { sku: string, reason: string }[] }}
 */
function planNewListings({ listings = [], products = [] }) {
  const savedIds = new Set(products.filter((p) => p.ebay_listing_id).map((p) => String(p.ebay_listing_id)));
  const savedSkus = new Set(products.map((p) => String(p.sku)));
  // Drafts and active rows not linked to eBay yet. Ended rows are finished, so they don't count.
  const unlinkedTitles = new Set(products.filter((p) => !p.ebay_listing_id && p.status !== "ended").map((p) => sameTitle(p.title)).filter(Boolean));
  const add = [];
  const held = [];
  const hold = (listing, reason) => held.push({ sku: String(listing.sku), reason: `new on eBay, not added: ${reason}` });
  for (const listing of listings) {
    if (!listing || !listing.ebayListingId || !listing.sku || savedIds.has(String(listing.ebayListingId))) continue;
    const quantity = Number(listing.quantity);
    if (savedSkus.has(String(listing.sku))) hold(listing, "this SKU is already saved but not linked to the listing");
    else if (Array.isArray(listing.variations) && listing.variations.length) hold(listing, "it has choices, so each choice needs its own item");
    else if (!Number.isInteger(quantity) || quantity < 0) hold(listing, `bad eBay count: ${listing.quantity}`);
    else if (unlinkedTitles.has(sameTitle(listing.title))) hold(listing, "an unlinked item with the same title is already saved");
    else add.push(listing);
  }
  return { add, held };
}

/** Saves each new listing. One failure is reported and the rest carry on. Null when there is nothing to do. */
async function newListingsStep({ tenantId, listings, products, blocked, deps = {} }) {
  if (blocked) return null;
  const { add, held } = planNewListings({ listings, products });
  if (!add.length && !held.length) return null;
  const result = { added: [], held, failed: [] };
  if (!add.length) return result;
  const { InventorySyncService } = require("./inventorySyncService");
  const service = deps.service || new InventorySyncService();
  for (const listing of add) {
    try {
      const out = await service.syncEbayProducts(tenantId, [listing]);
      if (out.errors.length) result.failed.push({ sku: listing.sku, reason: out.errors[0].error });
      else result.added.push({ sku: listing.sku, title: listing.title, quantity: Number(listing.quantity) });
    } catch (err) {
      result.failed.push({ sku: listing.sku, reason: err.message });
    }
  }
  return result;
}

module.exports = { planNewListings, newListingsStep };

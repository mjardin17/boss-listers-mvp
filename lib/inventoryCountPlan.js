/**
 * Quantity sync planner: one unit count per SKU, shared by every channel.
 * Pure function, no network and no database, so it can be tested and previewed safely.
 *
 * How a sale is detected without order webhooks: each channel has a baseline (the count we
 * last set there). A channel showing LESS than its baseline sold the difference.
 *   new count = database count + (eBay live - eBay baseline) - (Shopify baseline - Shopify live)
 * eBay is the source of truth, so a higher eBay count is a restock. A higher Shopify count is
 * drift and is corrected. A listing that is no longer live on eBay goes to zero everywhere.
 *
 * Fails closed: an empty eBay read, or too many listings missing at once, blocks the plan.
 *
 * GROUP LISTINGS: several products can share one eBay listing id. Which count each of them
 * follows is worked out here, from two inputs only — never from a second stock engine:
 *   - `groupVariations` (optional): Map of eBay listing id -> Map of variation SKU -> units
 *     still available, read from eBay's per-variation quantities. A product whose SKU is one
 *     of those variations follows ITS OWN count: when one choice sells, only that item drops.
 *   - two or more products sharing one listing id with no variations = one lot listing. Every
 *     member follows the shared lot count, so when a lot sells every member drops by the same
 *     units and a member's spare stock (more units than lots) is left alone.
 * A shared listing with a missing per-item count is held, never guessed.
 */

const MAX_GONE_FRACTION = 0.1; // more than this share missing from eBay at once = suspect read
const MIN_GONE_ALLOWED = 3;

const isCount = (n) => Number.isInteger(n) && n >= 0;

/**
 * @param {{ products: object[], ebay: Map<string, number>, shopify: Map<string, {qty:number,status:string}>,
 *           digitalSkus?: string[], maxGoneFraction?: number,
 *           groupVariations?: Map<string, Map<string, number>>|null }} input
 *   products: rows with sku, ebay_listing_id, quantity, last_ebay_quantity, status, shopify_baseline
 *   groupVariations: listing id -> (variation SKU -> units available on eBay), from the group
 *     listings in the live read. Absent means the caller saw no variation listings.
 * @returns {{ blocked: string|null, items: object[], skipped: object[], summary: object }}
 */
// acceptGone: a number Josh confirmed by hand ("I ended exactly N"). Lets that one run past the
// mass-missing brake only when the missing count matches exactly; an empty eBay read still blocks.
function planCounts({ products, ebay, shopify, digitalSkus = [], maxGoneFraction = MAX_GONE_FRACTION, acceptGone = null, groupVariations = null }) {
  const digital = new Set(digitalSkus.map((s) => String(s).toLowerCase()));
  // How many products share each listing id (counted over ALL rows, not only the ones that
  // will be counted: a member left out of the count still means the listing is shared).
  const members = new Map();
  for (const p of products) {
    const id = p && p.ebay_listing_id != null ? String(p.ebay_listing_id) : null;
    if (id) members.set(id, (members.get(id) || 0) + 1);
  }
  const group = { members, variations: groupVariations instanceof Map ? groupVariations : new Map() };
  const skipped = [];
  const counted = [];
  for (const p of products) {
    if (p.status !== "active" && p.status !== "out_of_stock") continue;
    if (digital.has(String(p.sku).toLowerCase())) { skipped.push({ sku: p.sku, why: "digital item, not counted" }); continue; }
    if (!p.ebay_listing_id) { skipped.push({ sku: p.sku, why: "no eBay listing id" }); continue; }
    counted.push(p);
  }

  const items = counted.map((p) => planOne(p, ebay, shopify, group));
  // Only listings BossListers still holds stock for count: one already at 0 is settled, not a new loss.
  // One missing GROUP listing is one missing listing, not one per member, or a single sell-out
  // would trip the brake on its own.
  const gone = new Set(items.filter((i) => i.ebayGone && i.dbQty > 0).map((i) => i.ebayListingId)).size;
  const allowed = Math.max(MIN_GONE_ALLOWED, Math.ceil(counted.length * maxGoneFraction));
  let blocked = null;
  if (counted.length && ebay.size === 0) blocked = "eBay returned no listings; refusing to zero the store";
  else if (gone > allowed && !(Number.isInteger(acceptGone) && acceptGone === gone)) blocked = `${gone} of ${counted.length} listings are missing from eBay at once (limit ${allowed}); looks like a bad read`;

  return {
    blocked,
    items,
    skipped,
    summary: {
      counted: counted.length,
      changed: items.filter((i) => i.actions.length).length,
      gone,
      oversold: items.filter((i) => i.oversoldBy > 0).length,
      errors: items.filter((i) => i.error).length,
    },
  };
}

function planOne(p, ebay, shopify, group) {
  const dbQty = Number(p.quantity);
  const item = { sku: p.sku, ebayListingId: String(p.ebay_listing_id), dbQty, newQty: dbQty, ebayGone: false, oversoldBy: 0, actions: [], notes: [] };
  const ebayLive = ebay.get(item.ebayListingId);
  const shop = shopify.get(p.sku);
  const shopActive = Boolean(shop && shop.status === "ACTIVE");
  const shared = (group.members.get(item.ebayListingId) || 0) > 1;
  const bySku = group.variations.get(item.ebayListingId);

  if (ebayLive !== undefined && !isCount(ebayLive)) return { ...item, error: `bad eBay count: ${ebayLive}` };
  if (shopActive && !isCount(shop.qty)) return { ...item, error: `bad Shopify count: ${shop.qty}` };
  if (!isCount(dbQty)) return { ...item, error: `bad database count: ${p.quantity}` };

  // The count this item follows on eBay: its own choice in a group listing, the shared lot
  // count, or — everywhere else — the listing's own count. Worked out before any math so a
  // group item without a trustworthy count stops here instead of being guessed at.
  let countLive = ebayLive;
  let kind = "single";
  if (ebayLive !== undefined) {
    if (bySku) {
      const variation = bySku.get(String(p.sku));
      if (variation !== undefined) {
        kind = "choices";
        if (!isCount(variation)) return { ...item, error: `bad eBay count: ${variation}` };
        countLive = variation;
      } else if (shared) {
        return { ...item, error: "on a group listing but eBay returned no stock count for this item" };
      }
    } else if (shared) {
      kind = "lot";
      if (!isCount(p.last_ebay_quantity)) {
        return { ...item, error: "no eBay baseline saved for this lot item; nothing was changed" };
      }
      if (dbQty < countLive) {
        return { ...item, error: `eBay offers ${countLive} lots but this item only holds ${dbQty}` };
      }
    }
  }
  if (kind !== "single") item.kind = kind;

  let shopSold = 0;
  if (shopActive) {
    const base = p.shopify_baseline;
    if (base === null || base === undefined) item.notes.push("no Shopify baseline yet: no sale inferred");
    else if (shop.qty < base) shopSold = base - shop.qty;
    else if (shop.qty > base) item.notes.push(`Shopify shows ${shop.qty}, baseline ${base}: drift, corrected`);
  }

  let raw;
  if (ebayLive === undefined) {
    item.ebayGone = true;
    item.notes.push("not live on eBay (sold out or ended)");
    raw = 0;
    item.baseline = 0;
  } else {
    const ebayBase = isCount(p.last_ebay_quantity) ? p.last_ebay_quantity : dbQty;
    raw = dbQty + (countLive - ebayBase) - shopSold;
    item.baseline = countLive;
  }
  item.newQty = Math.max(0, raw);
  item.oversoldBy = raw < 0 ? -raw : 0;
  if (item.oversoldBy) item.notes.push(`OVERSOLD by ${item.oversoldBy}: more sold than existed`);
  item.ebaySold = ebayLive === undefined ? null : Math.max(0, (isCount(p.last_ebay_quantity) ? p.last_ebay_quantity : dbQty) - countLive);
  item.shopifySold = shopSold;

  if (item.newQty !== dbQty) item.actions.push({ channel: "db", set: item.newQty });
  if (ebayLive !== undefined && countLive !== item.newQty) {
    if (kind === "choices") {
      // One choice sold out on eBay: revise just that variation (identified by its SKU).
      // Never end the listing — the other choices are still for sale on it.
      item.actions.push({ channel: "ebay", set: item.newQty, sku: p.sku });
    } else if (item.newQty === 0) {
      item.actions.push({ channel: "ebay", set: 0, manual: "end the eBay listing" });
    } else {
      item.actions.push({ channel: "ebay", set: item.newQty });
    }
  }
  if (shopActive && shop.qty !== item.newQty) item.actions.push({ channel: "shopify", set: item.newQty, compare: shop.qty });
  return item;
}

/**
 * Which group listing (if any) each product belongs to, for callers that act per SKU —
 * the Whatnot legs of the sync. A listing is a group when two or more products share its id;
 * it is "choices" when eBay returned variations for it, "lot" otherwise.
 * @param {object[]} products rows with sku and ebay_listing_id
 * @param {Map<string, Map<string, number>>|null} [variationsByListing] from the live read
 * @returns {Map<string, "choices"|"lot">}
 */
function groupModesFor(products, variationsByListing) {
  const members = new Map();
  for (const p of products || []) {
    const id = p && p.ebay_listing_id != null ? String(p.ebay_listing_id) : null;
    if (id) members.set(id, (members.get(id) || 0) + 1);
  }
  const modes = new Map();
  for (const p of products || []) {
    if (!p || p.sku == null || p.ebay_listing_id == null) continue;
    const id = String(p.ebay_listing_id);
    if ((members.get(id) || 0) < 2) continue;
    modes.set(String(p.sku), variationsByListing instanceof Map && variationsByListing.has(id) ? "choices" : "lot");
  }
  return modes;
}

/**
 * Says why a listing is missing from eBay's active list, from one eBay GetItem result.
 * "active" means eBay still lists it, so the list read missed it and nothing must be zeroed.
 * @param {object|undefined} item  the Item node of a Trading API GetItem response
 * @returns {"sold"|"ended"|"active"|"unknown"}
 */
function classifyEbayItem(item) {
  const status = item && item.SellingStatus && item.SellingStatus.ListingStatus;
  if (!status) return "unknown";
  if (status === "Active") return "active";
  const listed = Number(item.Quantity);
  const sold = Number(item.SellingStatus.QuantitySold || 0);
  return Number.isFinite(listed) && listed > 0 && sold >= listed ? "sold" : "ended";
}

/**
 * Decides what an unattended run may do with a plan.
 * It always may change the BossListers count. It may change eBay (lower a quantity, or end a
 * listing whose count reached zero) only when `ebayWrites` is on. Anything that is oversold,
 * has an error, or needs a change on any other site is held.
 * @param {{ blocked: string|null, items: object[] }} plan  from planCounts
 * @param {{ ebayWrites?: boolean }} [options]
 * @returns {{ blocked: string|null,
 *             apply: { sku: string, ebayListingId: string, from: number, to: number, needsEbayProof: boolean }[],
 *             ebay: { sku: string, ebayListingId: string, set: number, end: boolean }[],
 *             held: { sku: string, reason: string }[] }}
 */
function autoSteps(plan, { ebayWrites = false } = {}) {
  if (plan.blocked) return { blocked: plan.blocked, apply: [], ebay: [], held: [] };
  const apply = [];
  const ebay = [];
  const held = [];
  for (const item of plan.items) {
    if (item.error) { held.push({ sku: item.sku, reason: item.error }); continue; }
    if (item.newQty === item.dbQty && !item.actions.length) continue;
    if (item.oversoldBy > 0) { held.push({ sku: item.sku, reason: `sold ${item.oversoldBy} more than were in stock` }); continue; }
    const blocker = item.actions.find((a) => a.channel !== "db" && !(a.channel === "ebay" && ebayWrites));
    if (blocker) { held.push({ sku: item.sku, reason: blocker.manual ? `needs you to ${blocker.manual}` : `needs a change on ${blocker.channel}` }); continue; }
    if (item.newQty !== item.dbQty) {
      const step = { sku: item.sku, ebayListingId: item.ebayListingId, from: item.dbQty, to: item.newQty, needsEbayProof: Boolean(item.ebayGone) };
      // The eBay count this item's new baseline is: its own choice, the lot's count, or the
      // listing's count. Absent on hand-built plans, which then keep the caller's fallback.
      if (item.baseline !== undefined) step.baseline = item.baseline;
      apply.push(step);
    }
    const ebayAction = item.actions.find((a) => a.channel === "ebay");
    if (ebayAction) {
      const step = { sku: item.sku, ebayListingId: item.ebayListingId, set: ebayAction.set, end: ebayAction.set === 0 && !ebayAction.sku };
      // A group listing's choice carries its SKU so the revise targets that variation only.
      if (ebayAction.sku) step.variationSku = ebayAction.sku;
      ebay.push(step);
    }
  }
  return { blocked: null, apply, ebay, held };
}

module.exports = { planCounts, classifyEbayItem, autoSteps, groupModesFor, MAX_GONE_FRACTION, MIN_GONE_ALLOWED };

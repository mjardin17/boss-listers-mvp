// Combine the Lounge drafts Joshua ticks into ONE variation listing draft (one variation per
// draft). Joshua chooses the drafts; nothing is grouped automatically. Nothing is posted.
import crypto from "crypto";
import { getItem } from "./store";
import { addVariation, createGroupDraft, editGroupTitle, listGroupDrafts, type GroupDraft } from "./groupDrafts";
const { findBlockedListing } = require("../listingGuards");
const { variationBrand } = require("../variationDrafts");
const { MAX_VARIATIONS_PER_LISTING } = require("./ebayLimits");

const CAR_WORDS = /matchbox|hot wheels|die-?cast|toy car|car culture|mainline/i;

function sharedBrandTitle(titles: string[]): string {
  const first = titles[0].split(/\s+/);
  const common: string[] = [];
  for (let i = 0; i < first.length; i += 1) {
    const w = first[i].toLowerCase();
    if (titles.every((t) => t.toLowerCase().split(/\s+/)[i] === w)) common.push(first[i]);
    else break;
  }
  return common.join(" ");
}

export function combineItems(tenantId: string, ids: string[], grouping: { auto?: boolean; autoGroup?: boolean; handGrouped?: boolean } = {}): { ok: boolean; error?: string; draft?: GroupDraft } {
  if (grouping.auto || grouping.autoGroup || grouping.handGrouped === false) return { ok: false, error: "Joshua must hand-group the items. Nothing is grouped automatically." };
  const unique = [...new Set(ids.map(String))];
  if (unique.length < 2) return { ok: false, error: "Pick at least 2 drafts to put in one listing." };
  if (unique.length > MAX_VARIATIONS_PER_LISTING) return { ok: false, error: `eBay allows 2 to ${MAX_VARIATIONS_PER_LISTING} options in one listing. Pick ${MAX_VARIATIONS_PER_LISTING} or fewer by hand.` };
  const items = unique.map((id) => getItem(tenantId, id));
  if (items.some((i) => !i)) return { ok: false, error: "One of those drafts no longer exists." };
  if (
    items.some((i) =>
      findBlockedListing({
        title: i!.draft?.title,
        sku: i!.sku || i!.id,
        description: i!.draft?.description,
        condition: i!.draft?.condition,
        metadata: {
          brand: i!.draft?.brand,
          category: i!.draft?.category,
          card: i!.draft?.card,
          specifics: i!.draft?.specifics,
        },
      }),
    )
  ) {
    return { ok: false, error: "This item can't be listed or posted from Boss Listers." };
  }
  if (items.some((i) => i!.ebayListing)) return { ok: false, error: "One of those drafts is already listed on eBay and cannot be grouped." };
  if (items.some((i) => i!.status === "rejected")) return { ok: false, error: "One of those drafts was rejected and cannot be grouped." };
  const taken = new Set<string>();
  for (const g of listGroupDrafts(tenantId)) for (const v of g.variations) taken.add(v.itemId);
  if (unique.some((id) => taken.has(id))) return { ok: false, error: "One of those is already in a variation listing." };

  const brandCheck = variationBrand(items);
  if (!brandCheck.ok) return { ok: false, error: brandCheck.reason === "different" ? "A variation listing can only contain products of the same brand. Pick items from one brand." : "Add the brand to these drafts first. A variation listing can only contain products of the same brand." };
  const key = `pick:${crypto.createHash("sha1").update(unique.sort().join(",")).digest("hex").slice(0, 10)}`;
  const titles = items.map((i) => i!.draft?.title || "Item");
  const lane = titles.every((t) => CAR_WORDS.test(t)) ? "diecast" : "other";
  let last: GroupDraft | null = createGroupDraft(tenantId, key, lane, titles[0], { handGrouped: true, brand: brandCheck.brand });
  for (const item of items) {
    last = addVariation(tenantId, item!.id, key, lane, {
      sku: item!.sku || `IN-${item!.id.slice(0, 8).toUpperCase()}`,
      name: (item!.draft?.title || "Item").slice(0, 65),
      photoUrl: item!.photos[0] || null,
      photos: item!.photos,
      quantity: item!.quantity ?? item!.draft?.quantity ?? 1,
      priceSuggested: item!.manualPrice ?? item!.price?.suggested ?? null,
      priceBasis: item!.manualPrice != null || item!.price?.suggested == null ? "none" : "real-data",
      priceSource: item!.manualPrice != null ? "owner" : item!.price?.suggested != null ? "suggested" : "none",
      attributes: {},
      location: null,
    }) || last;
  }
  if (!last) return { ok: false, error: "Could not build the listing." };
  const brand = brandCheck.brand || sharedBrandTitle(titles).trim();
  const titled = brand ? editGroupTitle(tenantId, last.id, `${brand} - Pick Your Item (${items.length} to choose from)`) : null;
  return { ok: true, draft: titled || last };
}

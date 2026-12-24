// Combine the Lounge drafts Joshua ticks into ONE variation listing draft (one variation per
// draft). Joshua chooses the drafts; nothing is grouped automatically. Nothing is posted.
import crypto from "crypto";
import { getItem } from "./store";
import { addVariation, editGroupTitle, listGroupDrafts, type GroupDraft } from "./groupDrafts";
const { findBlockedListing } = require("../listingGuards");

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

export function combineItems(tenantId: string, ids: string[]): { ok: boolean; error?: string; draft?: GroupDraft } {
  const unique = [...new Set(ids.map(String))];
  if (unique.length < 2) return { ok: false, error: "Pick at least 2 drafts to put in one listing." };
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
  const taken = new Set<string>();
  for (const g of listGroupDrafts(tenantId)) for (const v of g.variations) taken.add(v.itemId);
  if (unique.some((id) => taken.has(id))) return { ok: false, error: "One of those is already in a variation listing." };

  const key = `pick:${crypto.createHash("sha1").update(unique.sort().join(",")).digest("hex").slice(0, 10)}`;
  const titles = items.map((i) => i!.draft?.title || "Item");
  const lane = titles.every((t) => CAR_WORDS.test(t)) ? "diecast" : "other";
  let last: GroupDraft | null = null;
  for (const item of items) {
    last = addVariation(tenantId, item!.id, key, lane, {
      name: (item!.draft?.title || "Item").slice(0, 60),
      photoUrl: item!.photos[0] || null,
      photos: item!.photos,
      quantity: 1,
      priceSuggested: item!.manualPrice ?? item!.price?.suggested ?? null,
      priceBasis: item!.price?.suggested == null ? "none" : "real-data",
      attributes: {},
      location: null,
    }) || last;
  }
  if (!last) return { ok: false, error: "Could not build the listing." };
  const brand = sharedBrandTitle(titles).trim();
  const titled = brand ? editGroupTitle(tenantId, last.id, `${brand} - Pick Your Item (${items.length} to choose from)`) : null;
  return { ok: true, draft: titled || last };
}

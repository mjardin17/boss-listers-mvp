// Combine several finished Lounge items (for example single cars) into ONE variation
// listing draft: one variation per item, with its own photo and suggested price.
// Nothing is posted; the group draft still needs Joshua's approval on /stock.
import { listItems } from "./store";
import { addVariation, listGroupDrafts, type GroupDraft } from "./groupDrafts";

const CAR_WORDS = /matchbox|hot wheels|die-?cast|toy car|car culture|mainline/i;
export const CARS_GROUP_KEY = "combined:cars";

type Candidate = { id: string; title: string; photo: string | null; price: number | null };

function alreadyCombined(tenantId: string): Set<string> {
  const ids = new Set<string>();
  for (const draft of listGroupDrafts(tenantId)) {
    for (const v of draft.variations) ids.add(v.itemId);
  }
  return ids;
}

/** Approved car items that are not yet in any group draft. */
export function combinableCars(tenantId: string): Candidate[] {
  const taken = alreadyCombined(tenantId);
  return listItems(tenantId)
    .filter((i) => i.status === "approved" && !taken.has(i.id) && CAR_WORDS.test(i.draft?.title || ""))
    .map((i) => ({
      id: i.id,
      title: i.draft.title || "Car",
      photo: i.photos[0] || null,
      price: i.manualPrice ?? i.price?.suggested ?? null,
    }));
}

/** Build (or extend) the one cars variation draft. Returns null when there is nothing to combine. */
export function combineCars(tenantId: string): GroupDraft | null {
  const cars = combinableCars(tenantId);
  let result: GroupDraft | null = null;
  for (const car of cars) {
    result = addVariation(tenantId, car.id, CARS_GROUP_KEY, "diecast", {
      name: car.title.slice(0, 60),
      photoUrl: car.photo,
      quantity: 1,
      priceSuggested: car.price,
      priceBasis: car.price == null ? "none" : "real-data",
      attributes: {},
      location: null,
    }) || result;
  }
  return result;
}

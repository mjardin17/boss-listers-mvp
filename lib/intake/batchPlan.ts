// lib/intake/batchPlan.ts
// Pure rules for the pile page: how many photos, how a batch splits into
// items, whether that should be one listing or a variation listing, and
// the price of one item versus the whole group. No network and no prices
// are invented here — a group total is only the single-item price times
// the count, and it is labeled as that.

export const EBAY_PHOTO_LIMIT = 24;

export type ListingShape = "single" | "variation" | "multi";
export type IntakeMode = "listing" | "inventory" | "pokemon";
export type IntakeDisposition = "inventory" | "draft" | "live";

const SHAPES: ListingShape[] = ["single", "variation", "multi"];
const MODES: IntakeMode[] = ["listing", "inventory", "pokemon"];
const DISPOSITIONS: IntakeDisposition[] = ["inventory", "draft", "live"];

const round2 = (n: number) => Math.round(n * 100) / 100;

export function clampPhotoCount(value: unknown, fallback = 6): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) return fallback;
  return Math.min(n, EBAY_PHOTO_LIMIT);
}

/** How an upload splits when Josh says how many photos belong to each item. */
export function planPhotoGroups(photoCount: number, perItem: unknown): { perItem: number; groups: number; leftover: number; warning: string } {
  const size = clampPhotoCount(perItem, 1);
  const count = Math.max(0, Math.floor(Number(photoCount) || 0));
  if (!count) return { perItem: size, groups: 0, leftover: 0, warning: "" };
  const groups = Math.ceil(count / size);
  const leftover = count % size;
  const warning = leftover && groups > 1
    ? `Last item has ${leftover} photo${leftover === 1 ? "" : "s"}, not ${size}. Check that last group before you approve it.`
    : "";
  return { perItem: size, groups, leftover, warning };
}

export function chunkPhotoUrls<T>(urls: T[], perItem: unknown): T[][] {
  const size = clampPhotoCount(perItem, 1);
  const groups: T[][] = [];
  for (let i = 0; i < urls.length; i += size) groups.push(urls.slice(i, i + size));
  return groups;
}

/**
 * Default listing shape.
 * Several items in one picture → one listing that contains all of them.
 * Separate picture groups of different items → one variation listing.
 * Josh can change the suggestion afterwards.
 */
export function suggestListingShape(input: { quantityInPhotos?: number; samePicture?: boolean; batchGroups?: number }): { shape: ListingShape; reason: string } {
  const groups = Math.max(1, Math.floor(Number(input?.batchGroups) || 1));
  const quantity = Math.max(1, Math.floor(Number(input?.quantityInPhotos) || 1));
  const samePicture = input?.samePicture === true && quantity > 1;
  if (groups > 1) {
    return {
      shape: "variation",
      reason: `${groups} separate picture groups look like different items. Suggested: one variation listing. You can change this.`,
    };
  }
  if (samePicture) {
    return {
      shape: "multi",
      reason: `${quantity} items are in the same picture. Suggested: one listing that contains all ${quantity}. You can change this.`,
    };
  }
  return { shape: "single", reason: "One item. A single listing." };
}

export function cleanMode(value: unknown): IntakeMode {
  const mode = String(value || "");
  return (MODES as string[]).includes(mode) ? mode as IntakeMode : "listing";
}

export function cleanDisposition(value: unknown, mode: IntakeMode): IntakeDisposition {
  if (mode === "inventory") return "inventory";
  const disposition = String(value || "");
  return (DISPOSITIONS as string[]).includes(disposition) ? disposition as IntakeDisposition : "draft";
}

export function cleanShape(value: unknown): ListingShape | null {
  const shape = String(value || "");
  return (SHAPES as string[]).includes(shape) ? shape as ListingShape : null;
}

export function cleanBatchId(value: unknown): string | null {
  const id = String(value || "").trim();
  return /^[A-Za-z0-9-]{8,40}$/.test(id) ? id : null;
}

/** Whole number of items visible together, capped so a bad read cannot explode a listing. */
export function cleanItemCount(value: unknown): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) return 1;
  return Math.min(n, 100);
}

export type GroupPrice = {
  suggested: number | null;
  basis: "calculated" | "partial" | "none";
  note: string;
  count: number;
  partial?: boolean;
  repeated?: boolean;
  pieces?: PricedPiece[];
};

export type SeenPiece = { name: string; count: number };

export type PricedPiece = {
  name: string;
  count: number;
  /** Price of one copy. Null when no source had a price. */
  amount: number | null;
  /** amount × count, or null when amount is missing. */
  line: number | null;
  note: string;
};

/**
 * Price of the whole group. Only calculated when a real single-item price
 * exists. It is not a sold price and not an asking price for the lot.
 */
export function groupPriceFromUnit(unit: unknown, count: unknown, sourceNote = "the single-item price"): GroupPrice {
  const n = Math.max(1, Math.floor(Number(count) || 1));
  if (n < 2) return { suggested: null, basis: "none", count: n, note: "One item, so there is no separate group price." };
  if (unit == null || unit === "") {
    return { suggested: null, basis: "none", count: n, note: `No single-item price, so the price of all ${n} together was not calculated.` };
  }
  const amount = Number(unit);
  if (!Number.isFinite(amount) || amount < 0) {
    return { suggested: null, basis: "none", count: n, note: `No single-item price, so the price of all ${n} together was not calculated.` };
  }
  const each = round2(amount);
  const total = round2(each * n);
  return {
    suggested: total,
    basis: "calculated",
    count: n,
    partial: false,
    repeated: true,
    pieces: [],
    note: `$${each} each × ${n} = $${total}. Calculated from ${sourceNote}. This is not a separate sold or asking price for the group.`,
  };
}

const pieceKey = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** Names and copy counts the photo read actually returned. Same names are merged. */
export function cleanPieces(input: unknown): SeenPiece[] {
  if (!Array.isArray(input)) return [];
  const merged = new Map<string, SeenPiece>();
  for (const raw of input.slice(0, 24)) {
    if (!raw || typeof raw !== "object") continue;
    const row = raw as { name?: unknown; title?: unknown; count?: unknown; quantity?: unknown };
    const name = String(row.name ?? row.title ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
    if (!name) continue;
    let count = Number(row.count ?? row.quantity ?? 1);
    if (!Number.isInteger(count) || count < 1) count = 1;
    count = Math.min(count, 100);
    const key = pieceKey(name);
    const prev = merged.get(key);
    if (prev) prev.count = Math.min(100, prev.count + count);
    else merged.set(key, { name, count });
  }
  return [...merged.values()];
}

/** True only when every copy is the same item. Different names are not repeats. */
export function piecesAreRepeats(pieces: SeenPiece[]): boolean {
  return pieces.length === 1 && pieces[0].count > 1;
}

function usableAmount(amount: unknown): number | null {
  if (amount == null || amount === "") return null;
  const n = Number(amount);
  if (!Number.isFinite(n) || n < 0) return null;
  return round2(n);
}

/**
 * Group total for what one picture shows.
 * Identical copies: one price times the count.
 * Different items: each price added up. A missing price is left out and the total is partial.
 */
export function groupPriceFromPieces(
  input: Array<{ name: string; count: number; amount: number | null; note?: string }>,
  options: { unidentified?: number; sourceNote?: string } = {},
): GroupPrice {
  const pieces = cleanPieces(input).map((piece) => {
    const raw = input.find((row) => pieceKey(row.name) === pieceKey(piece.name));
    return { ...piece, amount: raw ? raw.amount : null, note: raw?.note };
  });
  const unidentified = Math.max(0, Math.min(100, Math.floor(Number(options.unidentified) || 0)));
  const count = pieces.reduce((sum, piece) => sum + piece.count, 0) + unidentified;
  if (count < 2) {
    return { suggested: null, basis: "none", count: Math.max(count, 1), partial: false, repeated: false, pieces: [], note: "One item, so there is no separate group price." };
  }
  if (piecesAreRepeats(pieces) && unidentified === 0) {
    const unit = groupPriceFromUnit(pieces[0].amount, pieces[0].count, options.sourceNote || "the single-item price");
    const amount = usableAmount(pieces[0].amount);
    return {
      ...unit,
      repeated: true,
      pieces: [{
        name: pieces[0].name,
        count: pieces[0].count,
        amount,
        line: unit.suggested,
        note: pieces[0].note || unit.note,
      }],
    };
  }
  const priced: PricedPiece[] = pieces.map((piece) => {
    const amount = usableAmount(piece.amount);
    if (amount == null) {
      const why = piece.note ? `${piece.note} ` : "";
      return { name: piece.name, count: piece.count, amount: null, line: null, note: `${why}No price from any source. None was guessed.`.trim() };
    }
    const line = round2(amount * piece.count);
    const copies = piece.count > 1 ? `$${amount} each × ${piece.count} copies of the same item = $${line}.` : `$${amount}.`;
    return { name: piece.name, count: piece.count, amount, line, note: `${copies} ${piece.note || ""}`.trim() };
  });
  const missing = priced.filter((piece) => piece.line == null);
  const known = priced.reduce((sum, piece) => sum + (piece.line || 0), 0);
  const sum = priced.some((piece) => piece.line != null) ? round2(known) : null;
  const unidentifiedNote = unidentified > 0
    ? ` ${unidentified} other item${unidentified === 1 ? "" : "s"} in the picture ${unidentified === 1 ? "was" : "were"} not identified, so ${unidentified === 1 ? "it was" : "they were"} not priced.`
    : "";
  if (sum == null) {
    return {
      suggested: null,
      basis: "none",
      count,
      partial: true,
      repeated: false,
      pieces: priced,
      note: `No item in this picture had a price, so the group total was not calculated. Nothing was guessed.${unidentifiedNote}`,
    };
  }
  const partial = missing.length > 0 || unidentified > 0;
  if (partial) {
    const names = missing.map((piece) => piece.name).join(", ");
    const leftOut = names ? ` No price for ${names}, so ${missing.length === 1 ? "that item was" : "those items were"} left out and nothing was guessed.` : "";
    return {
      suggested: sum,
      basis: "partial",
      count,
      partial: true,
      repeated: false,
      pieces: priced,
      note: `Partial total $${sum} from the items that had their own price.${leftOut}${unidentifiedNote} This is not one price times ${count}.`,
    };
  }
  const parts = priced.map((piece) => `$${piece.line}`).join(" + ");
  return {
    suggested: sum,
    basis: "calculated",
    count,
    partial: false,
    repeated: false,
    pieces: priced,
    note: `${parts} = $${sum}. Sum of each item's own price, not one price times the count.`,
  };
}

export type DraftEdits = {
  title?: string;
  description?: string;
  condition?: string;
  brand?: string | null;
  category?: string | null;
  price?: number;
  quantity?: number;
  features?: string[];
};

export function cleanEdits(input: unknown): { ok: boolean; errors: string[]; edits: DraftEdits } {
  const src = input && typeof input === "object" ? input as Record<string, unknown> : {};
  const edits: DraftEdits = {};
  const errors: string[] = [];
  if (src.title != null) {
    const title = String(src.title).replace(/\s+/g, " ").trim().slice(0, 120);
    if (!title) errors.push("The title cannot be empty.");
    else edits.title = title;
  }
  if (src.description != null) {
    edits.description = String(src.description).replace(/\s+/g, " ").trim().slice(0, 1500);
  }
  if (src.condition != null) {
    const condition = String(src.condition).replace(/\s+/g, " ").trim().slice(0, 40);
    if (!condition) errors.push("The condition cannot be empty.");
    else edits.condition = condition;
  }
  if (src.brand != null) edits.brand = String(src.brand).replace(/\s+/g, " ").trim().slice(0, 60) || null;
  if (src.category != null) edits.category = String(src.category).replace(/\s+/g, " ").trim().slice(0, 60) || null;
  if (src.price != null && src.price !== "") {
    const price = round2(Number(src.price));
    if (!Number.isFinite(price) || price < 0) errors.push("The price must be a number, 0 or more.");
    else edits.price = price;
  }
  if (src.quantity != null && src.quantity !== "") {
    const quantity = Number(src.quantity);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 100) errors.push("Quantity must be a whole number from 1 to 100.");
    else edits.quantity = quantity;
  }
  if (src.features != null) {
    const raw = Array.isArray(src.features) ? src.features : String(src.features).split(",");
    edits.features = raw.map((x) => String(x).replace(/\s+/g, " ").trim().slice(0, 80)).filter(Boolean).slice(0, 12);
  }
  return { ok: errors.length === 0, errors, edits };
}

type DraftLike = {
  title?: string;
  description?: string;
  condition?: string | null;
  brand?: string | null;
  category?: string | null;
  features?: string[];
};

/** Josh's typed fields win over anything a buddy wrote. */
export function overlayEdits<T extends DraftLike>(draft: T, edits: DraftEdits | null | undefined): T {
  if (!edits) return draft;
  const next = { ...draft };
  if (edits.title) next.title = edits.title;
  if (edits.description != null) next.description = edits.description;
  if (edits.condition) next.condition = edits.condition;
  if (edits.brand !== undefined) next.brand = edits.brand;
  if (edits.category !== undefined) next.category = edits.category;
  if (edits.features) next.features = edits.features;
  return next;
}

export function listingQuantity(item: { quantity?: number; listingShape?: ListingShape | null }): number {
  if (item?.listingShape === "multi") {
    const n = Math.floor(Number(item.quantity) || 1);
    return n >= 1 ? n : 1;
  }
  return 1;
}

export function listingPrice(item: {
  edits?: DraftEdits | null;
  listingShape?: ListingShape | null;
  groupPrice?: { suggested?: number | null; basis?: string | null } | null;
  price?: { suggested?: number | null } | null;
}): number {
  if (item?.edits && item.edits.price != null && Number.isFinite(Number(item.edits.price))) return round2(Number(item.edits.price));
  if (item?.listingShape === "multi" && item.groupPrice && item.groupPrice.basis !== "partial" && item.groupPrice.suggested != null && Number.isFinite(Number(item.groupPrice.suggested))) {
    return round2(Number(item.groupPrice.suggested));
  }
  if (item?.price && item.price.suggested != null && Number.isFinite(Number(item.price.suggested))) return round2(Number(item.price.suggested));
  return 0;
}

export function listingDescription(item: { draft?: { description?: string; title?: string }; listingShape?: ListingShape | null; quantity?: number }): string {
  const base = String(item?.draft?.description || item?.draft?.title || "").trim();
  const count = Math.floor(Number(item?.quantity) || 1);
  if (item?.listingShape === "multi" && count > 1) {
    const prefix = `Lot of ${count}.`;
    return base.startsWith(prefix) ? base : `${prefix} ${base}`.trim();
  }
  return base;
}

const normTitle = (value: unknown) => String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** Consecutive items in the same upload that the buddies gave the same name. */
export function repeatedTitleHints(items: Array<{ id?: string; batchId?: string | null; draft?: { title?: string }; status?: string }>): Array<{ id: string; otherId: string; title: string }> {
  const hints = [];
  const list = Array.isArray(items) ? items : [];
  for (let i = 0; i < list.length - 1; i += 1) {
    const a = list[i];
    const b = list[i + 1];
    if (!a?.batchId || a.batchId !== b?.batchId) continue;
    if (a.status === "rejected" || b.status === "rejected") continue;
    const left = normTitle(a.draft?.title);
    const right = normTitle(b.draft?.title);
    if (left && left === right) hints.push({ id: String(a.id), otherId: String(b.id), title: String(a.draft?.title) });
  }
  return hints;
}

type VariationSource = {
  id: string;
  sku?: string | null;
  batchId?: string | null;
  status?: string;
  photos?: string[];
  draft?: { title?: string; description?: string; condition?: string | null; category?: string | null };
  edits?: DraftEdits | null;
  price?: { suggested?: number | null } | null;
};

/** The body POST /api/listings/variation-drafts already accepts. */
export function buildVariationDraft(items: VariationSource[]): { ok: true; draft: { parent: Record<string, unknown>; variations: Record<string, unknown>[]; buying: { multiPick: boolean; bundles: number[]; lotSwitch: boolean } } } | { ok: false; error: string } {
  const ready = (Array.isArray(items) ? items : []).filter((item) => item && item.status !== "rejected" && String(item.draft?.title || "").trim());
  if (ready.length < 2) return { ok: false, error: "A variation listing needs at least 2 items with names." };
  const used = new Set<string>();
  const variations = ready.map((item) => {
    const base = String(item.draft?.title || "").trim().slice(0, 60);
    let name = base;
    let n = 2;
    while (used.has(name.toLowerCase())) {
      const suffix = ` ${n}`;
      name = `${base.slice(0, 60 - suffix.length)}${suffix}`;
      n += 1;
    }
    used.add(name.toLowerCase());
    const typed = item.edits && item.edits.price != null ? item.edits.price : item.price?.suggested;
    const photos = (Array.isArray(item.photos) ? item.photos : []).filter((u) => /^https:\/\//i.test(String(u))).slice(0, EBAY_PHOTO_LIMIT);
    return {
      name,
      sku: item.sku || `IN-${String(item.id).replace(/-/g, "").slice(0, 8).toUpperCase()}`,
      price: typed == null || typed === "" as unknown ? "" : typed,
      quantity: 1,
      image_urls: photos,
      condition: item.draft?.condition || "",
      description: item.draft?.description || "",
      attributes: {},
      active: true,
    };
  });
  const batch = String(ready[0].batchId || ready[0].id || "pile").replace(/[^A-Za-z0-9-]/g, "").slice(0, 24);
  return {
    ok: true,
    draft: {
      parent: {
        sku: `PILE-${batch}`.slice(0, 40),
        title: `Variation listing (${ready.length} items)`.slice(0, 80),
        description: ready.map((item) => `${item.draft?.title}: ${item.draft?.description || "See the photos."}`).join("\n").slice(0, 4000),
        condition: ready[0].draft?.condition || "used",
        category: ready[0].draft?.category || null,
      },
      variations,
      buying: { multiPick: false, bundles: [], lotSwitch: true },
    },
  };
}

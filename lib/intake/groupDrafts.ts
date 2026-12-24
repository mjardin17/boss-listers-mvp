// lib/intake/groupDrafts.ts
// Group drafts: ONE variation listing draft covering several intake items that
// share a groupKey. Every variation is one physical item (own photo, own price,
// own stock count). Joshua reviews the whole group on one screen, can remove a
// variation, split one out to solo, edit prices, and approve the whole listing.
// Approval marks it ready — nothing goes live until Joshua's OK in the Lounge.
//
// Kept in a local JSON file (git-ignored), scoped to tenant, like intake items.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { findBlockedListing } from "../listingGuards";
const { isHandGrouped } = require("../variationDrafts");

export type GroupVariation = {
  /** Intake item id this variation represents. */
  itemId: string;
  /** Stable eBay SKU saved when the option is posted. */
  sku?: string;
  /** Buyer-facing choice name (e.g. '2024 Mainline #42', 'Lavender'). */
  name: string;
  /** Variation photo URL (https, from the Lounge upload). */
  photoUrl: string | null;
  /** Every photo of this option, shown when Joshua opens it. */
  photos?: string[];
  /** Quantity of this physical item. */
  quantity: number;
  /** Price suggestion from eBay median (null = Joshua sets it). */
  priceSuggested: number | null;
  /** Price basis: 'real-data' or 'none'. */
  priceBasis: "real-data" | "none";
  /** Distinguishes a Joshua-entered price from an asking-price suggestion. */
  priceSource?: "owner" | "suggested" | "none";
  /** Optional per-option attributes: size, scent, color, style, … */
  attributes: Record<string, string | null>;
  /** Location: shelf/bin/box for this specific item. */
  location: string | null;
  /** Split to solo: when true this variation is pulled out of the group. */
  splitToSolo: boolean;
};

export type GroupDraft = {
  id: string;
  tenantId: string;
  groupKey: string;
  lane: string;
  /** Listing title, max 80 chars, counted exactly. */
  title: string;
  /** How many intake items are in this group. */
  itemCount: number;
  /** One variation per item. */
  variations: GroupVariation[];
  /** 'draft' | 'ready' | 'approved' — ready = Joshua OK'd; approved also covers posted legacy data. */
  status: "draft" | "ready" | "approved";
  /** Only explicit hand-picked groups are eligible for the eBay variation preview. */
  handGrouped?: boolean;
  brand?: string | null;
  variationAspect?: string | null;
  description?: string | null;
  category?: string | null;
  categoryId?: string | null;
  condition?: string | null;
  specifics?: Record<string, string>;
  ebayListing?: { id: string; url?: string; listedAt?: string; groupKey?: string; offerIds?: Record<string, string>; endedAt?: string; inStock?: boolean; stockError?: string | null; check?: string } | null;
  createdAt: string;
  updatedAt: string;
};

const MAX_TITLE = 80;
const MAX_ITEMS = 250; // eBay max variations per listing (see lib/intake/ebayLimits.js)

const filePath = () => process.env.INTAKE_FILE
  ? path.join(path.dirname(process.env.INTAKE_FILE), "group-drafts.json")
  : path.join(process.cwd(), "data", "group-drafts.json");

function readAll(): GroupDraft[] {
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath(), "utf8"));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeAll(drafts: GroupDraft[]): void {
  fs.mkdirSync(path.dirname(filePath()), { recursive: true });
  fs.writeFileSync(filePath(), JSON.stringify(drafts.slice(-MAX_ITEMS), null, 2));
}

export function listGroupDrafts(tenantId: string): GroupDraft[] {
  return readAll().filter((d) => d.tenantId === tenantId).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function getGroupDraft(tenantId: string, id: string): GroupDraft | null {
  return readAll().find((d) => d.tenantId === tenantId && d.id === id) || null;
}

export function getGroupDraftByKey(tenantId: string, groupKey: string): GroupDraft | null {
  return readAll().find((d) => d.tenantId === tenantId && d.groupKey === groupKey) || null;
}

/** Scoped update for confirmed eBay listing/option changes; never touches another tenant. */
export function updateGroupDraft(tenantId: string, id: string, change: (draft: GroupDraft) => Partial<GroupDraft>): GroupDraft | null {
  const all = readAll();
  const index = all.findIndex((d) => d.tenantId === tenantId && d.id === id);
  if (index < 0) return null;
  const next = { ...all[index], ...change(all[index]), updatedAt: new Date().toISOString() };
  writeAll([...all.slice(0, index), next, ...all.slice(index + 1)]);
  return next;
}

/** Create a new group draft for a groupKey. Returns null if one already exists. */
export function createGroupDraft(tenantId: string, groupKey: string, lane: string, title: string, setup: Partial<Pick<GroupDraft, "handGrouped" | "brand" | "variationAspect" | "description" | "category" | "categoryId" | "condition" | "specifics">> = {}): GroupDraft | null {
  const existing = getGroupDraftByKey(tenantId, groupKey);
  if (existing) return existing;
  const stamp = new Date().toISOString();
  const draft: GroupDraft = {
    id: crypto.randomUUID(),
    tenantId, groupKey, lane,
    title: title.slice(0, MAX_TITLE),
    itemCount: 0,
    variations: [],
    status: "draft",
    handGrouped: isHandGrouped({ groupKey }),
    ...setup,
    createdAt: stamp, updatedAt: stamp,
  };
  writeAll([...readAll(), draft]);
  return draft;
}

/** Add an intake item as a variation to a group draft. Creates the draft if needed. */
export function addVariation(tenantId: string, itemId: string, groupKey: string, lane: string,
  variation: { sku?: string; name: string; photoUrl: string | null; photos?: string[]; quantity: number; priceSuggested: number | null; priceBasis: "real-data" | "none"; priceSource?: "owner" | "suggested" | "none"; attributes: Record<string, string | null>; location: string | null }): GroupDraft | null {
  let draft = getGroupDraftByKey(tenantId, groupKey);
  if (!draft) {
    draft = createGroupDraft(tenantId, groupKey, lane, variation.name);
    if (!draft) return null;
  }
  if (draft.ebayListing) return null;
  // Don't duplicate an item already in the group
  if (draft.variations.some((v) => v.itemId === itemId)) return draft;
  if (draft.variations.length >= MAX_ITEMS) return draft; // full — caller should split
  // Hard block: a Base Set 2 Charizard 4/130 can never enter a group draft,
  // whatever lane it was classified in.
  const blocked = findBlockedListing({ title: variation.name, sku: itemId });
  if (blocked) return null;
  const next: GroupDraft = {
    ...draft,
    variations: [...draft.variations, { itemId, ...variation, splitToSolo: false }],
    itemCount: draft.variations.length + 1,
    updatedAt: new Date().toISOString(),
  };
  // Retitle to something coherent for the group (first variation name + count)
  next.title = groupTitle(lane, next.variations.length).slice(0, MAX_TITLE);
  writeAll([...readAll().map((d) => (d.id === next.id ? next : d))]);
  return next;
}

/** Remove a variation from a group (split to solo). */
export function removeVariation(tenantId: string, groupKey: string, itemId: string): GroupDraft | null {
  const draft = getGroupDraftByKey(tenantId, groupKey);
  if (!draft || draft.ebayListing) return null;
  const next: GroupDraft = {
    ...draft,
    variations: draft.variations.filter((v) => v.itemId !== itemId),
    itemCount: Math.max(0, draft.variations.length - 1),
    updatedAt: new Date().toISOString(),
  };
  if (next.variations.length > 0) {
    next.title = groupTitle(draft.lane, next.variations.length).slice(0, MAX_TITLE);
  }
  writeAll([...readAll().map((d) => (d.id === next.id ? next : d))]);
  return next;
}

/** Mark a variation to be split out to a solo listing. */
export function markSplitToSolo(tenantId: string, groupKey: string, itemId: string): GroupDraft | null {
  const draft = getGroupDraftByKey(tenantId, groupKey);
  if (!draft || draft.ebayListing) return null;
  const next: GroupDraft = {
    ...draft,
    variations: draft.variations.map((v) => v.itemId === itemId ? { ...v, splitToSolo: true } : v),
    updatedAt: new Date().toISOString(),
  };
  writeAll([...readAll().map((d) => (d.id === next.id ? next : d))]);
  return next;
}

/** Edit a variation's price suggestion. */
export function editVariationPrice(tenantId: string, groupKey: string, itemId: string, price: number | null, source: "owner" | "suggested" = "owner"): GroupDraft | null {
  const draft = getGroupDraftByKey(tenantId, groupKey);
  if (!draft || draft.ebayListing) return null;
  const next: GroupDraft = {
    ...draft,
    variations: draft.variations.map((v) => v.itemId === itemId && !(source === "suggested" && v.priceSource === "owner") ? { ...v, priceSuggested: price, priceBasis: source === "suggested" && price != null ? "real-data" : "none", priceSource: price == null ? "none" : source } : v),
    updatedAt: new Date().toISOString(),
  };
  writeAll([...readAll().map((d) => (d.id === next.id ? next : d))]);
  return next;
}

/** Set a variation's location. */
export function editVariationLocation(tenantId: string, groupKey: string, itemId: string, location: string | null): GroupDraft | null {
  const draft = getGroupDraftByKey(tenantId, groupKey);
  if (!draft) return null;
  const next: GroupDraft = {
    ...draft,
    variations: draft.variations.map((v) => v.itemId === itemId ? { ...v, location } : v),
    updatedAt: new Date().toISOString(),
  };
  writeAll([...readAll().map((d) => (d.id === next.id ? next : d))]);
  return next;
}

/** Edit the group draft title (eBay hard limit: 80 chars, counted exactly). */
export function editGroupTitle(tenantId: string, id: string, title: string): GroupDraft | null {
  const all = readAll();
  const index = all.findIndex((d) => d.tenantId === tenantId && d.id === id);
  if (index === -1 || all[index].ebayListing) return null;
  const next: GroupDraft = {
    ...all[index],
    title: title.slice(0, MAX_TITLE),
    updatedAt: new Date().toISOString(),
  };
  writeAll([...all.slice(0, index), next, ...all.slice(index + 1)]);
  return next;
}

/** Approve the whole group draft (marks ready, nothing posted live). */
export function approveGroupDraft(tenantId: string, id: string): GroupDraft | null {
  const all = readAll();
  const index = all.findIndex((d) => d.tenantId === tenantId && d.id === id);
  if (index === -1 || !isHandGrouped(all[index]) || all[index].ebayListing) return null;
  const next: GroupDraft = { ...all[index], status: "ready", updatedAt: new Date().toISOString() };
  writeAll([...all.slice(0, index), next, ...all.slice(index + 1)]);
  return next;
}

/** A coherent group title from the lane and variation count. */
function groupTitle(lane: string, count: number): string {
  const byLane: Record<string, string> = {
    diecast: "Die-Cast Toy Cars - Pick Your Car",
    cards: "Trading Cards - Pick Your Card",
    hygiene: "pick yours",
    apparel: "pick yours",
    comics: "Comics - Pick Your Issue",
  };
  const base = byLane[lane] || "pick yours";
  return count > 1 ? `${base} (${count} to choose from)` : base;
}

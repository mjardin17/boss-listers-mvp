// lib/intake/store.ts
// The Buddy Lounge intake queue: one record per physical item, with the
// photos Josh uploaded and what each boss did to it. Kept in a local JSON
// file (git-ignored, like the buddy lessons) and always scoped to a tenant.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { EBAY_PHOTO_LIMIT, type DraftEdits, type IntakeDisposition, type IntakeMode, type ListingShape } from "./batchPlan";

export type IntakeStage = "identify" | "listing" | "price" | "draft" | "review";
export type IntakeStatus = "queued" | "working" | "needs_ok" | "stuck" | "approved" | "rejected";

export type IntakeLog = { at: string; boss: string; text: string; provider?: string };

export type IntakeDraft = {
  title?: string;
  brand?: string | null;
  category?: string | null;
  condition?: string | null;
  /** Damage or wear seen in the photos, e.g. a cracked box edge. Must appear in the listing. */
  flaws?: string[];
  description?: string;
  features?: string[];
  tags?: string[];
  confidence?: number;
};

export type IntakePrice = { suggested: number | null; basis: "real-data" | "none" | "manual" | "calculated"; note: string };

export type IntakePiece = { name: string; count: number; amount: number | null; line: number | null; note: string };

export type IntakeGroupPrice = {
  suggested: number | null;
  basis: "calculated" | "partial" | "none";
  note: string;
  count: number;
  partial?: boolean;
  repeated?: boolean;
  pieces?: IntakePiece[];
};

export type IntakeContent = { name: string; count: number };

export type IntakeItem = {
  id: string;
  tenantId: string;
  photos: string[];
  stage: IntakeStage;
  status: IntakeStatus;
  draft: IntakeDraft;
  price: IntakePrice | null;
  /** Price of every item in the photo together. Null when there is only one. */
  groupPrice: IntakeGroupPrice | null;
  /** How many separate items the photos show. 1 unless they share one picture. */
  quantity: number;
  samePicture: boolean;
  /** Distinct items seen in the photos. One row with count > 1 means copies of the same item. */
  contents: IntakeContent[] | null;
  /** True only when contents is copies of one item. Different names are not repeats. */
  repeated: boolean;
  /** Items in the picture that were counted but not named, so they cannot be priced. */
  unidentified: number;
  mode: IntakeMode;
  disposition: IntakeDisposition;
  listingShape: ListingShape | null;
  listingShapeReason: string | null;
  /** True once Josh picks a shape himself, so a later run does not overwrite it. */
  listingShapeChosen: boolean;
  batchId: string | null;
  /** Fields Josh typed. These win over the buddies. */
  edits: DraftEdits | null;
  /** Pokémon card read from the photos. Display only; prices live on gradeLadder. */
  card: { name: string | null; set: string | null; cardNumber: string | null; rarity: string | null; holo: boolean | null; reverseHolo: boolean | null; condition: string | null } | null;
  cardFields: Record<string, unknown> | null;
  cardStatus: string | null;
  gradeLadder: Record<string, unknown> | null;
  sku: string | null;
  log: IntakeLog[];
  error: string | null;
  createdAt: string;
  updatedAt: string;
};

/** eBay allows 24 photos on a listing. The pile page uses the same cap. */
export const MAX_PHOTOS_PER_ITEM = EBAY_PHOTO_LIMIT;
const MAX_ITEMS = 500;
const MAX_LOG = 40;

const filePath = () => process.env.INTAKE_FILE || path.join(process.cwd(), "data", "intake-items.json");

function readAll(): IntakeItem[] {
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath(), "utf8"));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeAll(items: IntakeItem[]): void {
  fs.mkdirSync(path.dirname(filePath()), { recursive: true });
  fs.writeFileSync(filePath(), JSON.stringify(items.slice(-MAX_ITEMS), null, 2));
}

/** Only https photo links that came from our own upload route are accepted. */
export function cleanPhotoUrls(input: unknown): string[] {
  const list = Array.isArray(input) ? input : [];
  const urls = list.map((u) => String(u || "").trim()).filter((u) => /^https:\/\/[^\s]+$/i.test(u) && u.length < 600);
  return [...new Set(urls)].slice(0, MAX_PHOTOS_PER_ITEM);
}

export function addItem(tenantId: string, photos: unknown, now = new Date(), options: { mode?: IntakeMode; disposition?: IntakeDisposition; batchId?: string | null } = {}): IntakeItem | null {
  const urls = cleanPhotoUrls(photos);
  if (!tenantId || !urls.length) return null;
  const stamp = now.toISOString();
  const mode = options.mode || "listing";
  const item: IntakeItem = {
    id: crypto.randomUUID(), tenantId, photos: urls, stage: "identify", status: "queued",
    draft: {}, price: null, groupPrice: null, quantity: 1, samePicture: false,
    contents: null, repeated: false, unidentified: 0,
    mode, disposition: options.disposition || (mode === "inventory" ? "inventory" : "draft"),
    listingShape: null, listingShapeReason: null, listingShapeChosen: false, batchId: options.batchId || null,
    edits: null, card: null, cardFields: null, cardStatus: null, gradeLadder: null,
    sku: null, log: [], error: null, createdAt: stamp, updatedAt: stamp,
  };
  writeAll([...readAll(), item]);
  return item;
}

export function listItems(tenantId: string): IntakeItem[] {
  return readAll().filter((i) => i.tenantId === tenantId).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function getItem(tenantId: string, id: string): IntakeItem | null {
  return readAll().find((i) => i.tenantId === tenantId && i.id === id) || null;
}

/** Returns a new item with the changes applied and saves it. Never edits the old object. */
export function updateItem(tenantId: string, id: string, change: (item: IntakeItem) => Partial<IntakeItem>, now = new Date()): IntakeItem | null {
  const all = readAll();
  const index = all.findIndex((i) => i.tenantId === tenantId && i.id === id);
  if (index === -1) return null;
  const next: IntakeItem = { ...all[index], ...change(all[index]), updatedAt: now.toISOString() };
  next.log = next.log.slice(-MAX_LOG);
  writeAll([...all.slice(0, index), next, ...all.slice(index + 1)]);
  return next;
}

export function withLog(item: IntakeItem, boss: string, text: string, provider?: string, now = new Date()): IntakeLog[] {
  return [...item.log, { at: now.toISOString(), boss, text: text.slice(0, 300), ...(provider ? { provider } : {}) }];
}

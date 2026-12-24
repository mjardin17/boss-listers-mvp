// lib/intake/store.ts
// The Buddy Lounge intake queue: one record per physical item, with the
// photos Josh uploaded and what each boss did to it. Kept in a local JSON
// file (git-ignored, like the buddy lessons) and always scoped to a tenant.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

export type IntakeStage = "identify" | "listing" | "price" | "draft" | "review";
export type IntakeStatus = "queued" | "working" | "needs_ok" | "stuck" | "approved" | "rejected";

export type IntakeLog = { at: string; boss: string; text: string; provider?: string };

export type IntakeDraft = {
  title?: string;
  brand?: string | null;
  category?: string | null;
  condition?: string | null;
  quantity?: number | null;
  /** Damage or wear seen in the photos, e.g. a cracked box edge. Must appear in the listing. */
  flaws?: string[];
  description?: string;
  features?: string[];
  tags?: string[];
  confidence?: number;
  /** Item specifics copied from the eBay listing Joshua started from (facts only). */
  specifics?: Record<string, string>;
  ebayCategoryId?: string | null;
  startedFrom?: string | null;
  /** Set only when the item is a trading card: what the grade prices search for. */
  card?: { name: string; set: string; number: string; year: string } | null;
  /** Variation-system classification, set by the classify boss after identify. */
  lane?: "diecast" | "cards" | "figures" | "hygiene" | "apparel" | "comics" | "other";
  /** Items with the same groupKey collect into one variation listing draft. Null = solo. */
  groupKey?: string | null;
  /** True when the item must be listed solo (never buried in a pick-yours pile). */
  solo?: boolean;
  /** Human reason for solo routing (shown on the review screen). */
  soloReason?: string | null;
};

export type IntakeGrade = { label: string; median: number | null; listings: number; sold: string; priceCharting?: string };
export type IntakePrice = { suggested: number | null; basis: "real-data" | "none"; note: string; grades?: IntakeGrade[] };

export type IntakeItem = {
  id: string;
  tenantId: string;
  photos: string[];
  /** Photo Studio Step 5: snapshot of `photos` before the first studio edit replaced one. Originals are always kept. */
  originalPhotos?: string[];
  stage: IntakeStage;
  status: IntakeStatus;
  draft: IntakeDraft;
  price: IntakePrice | null;
  /** Explicit owner-entered Lounge price, preserved over automated price lookup. */
  manualPrice?: number | null;
  /** Optional physical count when Joshua supplied it; default for a photo item is 1. */
  quantity?: number | null;
  sku: string | null;
  /** Set once this draft is live on eBay. A draft that has it is never posted again. */
  ebayListing?: {
    id: string; url: string; listedAt: string;
    /** True once the stock row is tied to the listing, so the stock sync counts it. */
    inStock?: boolean;
    /** Why the last try to tie it failed. */
    stockError?: string | null;
  } | null;
  log: IntakeLog[];
  error: string | null;
  createdAt: string;
  updatedAt: string;
};

export const MAX_PHOTOS_PER_ITEM = 8;
const MAX_ITEMS = 500;
const MAX_LOG = 40;

const filePath = () => process.env.INTAKE_FILE || path.join(process.cwd(), "data", "intake-items.json");

export function readAll(): IntakeItem[] {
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

export function addItem(tenantId: string, photos: unknown, now = new Date()): IntakeItem | null {
  const urls = cleanPhotoUrls(photos);
  if (!tenantId || !urls.length) return null;
  const stamp = now.toISOString();
  const item: IntakeItem = {
    id: crypto.randomUUID(), tenantId, photos: urls, stage: "identify", status: "queued",
    draft: {}, price: null, sku: null, log: [], error: null, createdAt: stamp, updatedAt: stamp,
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

/**
 * Photo Studio Step 5: swap one draft photo for its saved edited copy.
 * The first replacement snapshots the current photos into `originalPhotos`
 * (kept forever; later edits never overwrite that first snapshot). Returns
 * null for a bad index/URL or unknown draft. Local store only — nothing is
 * uploaded anywhere by this call.
 */
export function replaceItemPhoto(tenantId: string, id: string, photoIndex: number, photoUrl: unknown, now = new Date()): IntakeItem | null {
  const urls = cleanPhotoUrls([photoUrl]);
  if (!urls.length || !Number.isInteger(photoIndex) || photoIndex < 0) return null;
  const item = getItem(tenantId, id);
  if (!item || photoIndex >= item.photos.length) return null;
  return updateItem(tenantId, id, (cur) => ({
    photos: cur.photos.map((u, i) => (i === photoIndex ? urls[0] : u)),
    originalPhotos: cur.originalPhotos && cur.originalPhotos.length ? cur.originalPhotos : [...cur.photos],
  }), now);
}

export function withLog(item: IntakeItem, boss: string, text: string, provider?: string, now = new Date()): IntakeLog[] {
  return [...item.log, { at: now.toISOString(), boss, text: text.slice(0, 300), ...(provider ? { provider } : {}) }];
}

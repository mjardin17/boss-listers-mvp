// lib/lots.js
// Lots: ONE listing draft covering several inventory items as a single lot —
// one price for everything together (e.g. a 5-car lot: one price, quantity =
// the number of complete lots). A lot exists ONLY because Josh asked for one;
// nothing groups automatically. Lots are private drafts until Josh confirms a
// listing preview — nothing is listed, posted or synced from this file.
//
// Kept in a local JSON file (git-ignored), scoped to tenant, like intake items.

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const MAX_TITLE = 80; // eBay title length — keep the lot listing-ready
const MAX_MEMBERS = 250; // eBay variation ceiling reused as a safe bound
const SKU_RE = /^[A-Za-z0-9._-]{1,60}$/;
const HISTORY = 10; // snapshots kept per lot for Undo

const filePath = () => process.env.LOTS_FILE
  ? process.env.LOTS_FILE
  : path.join(process.cwd(), "data", "lots.json");

function readAll() {
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath(), "utf8"));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}
function writeAll(lots) {
  const file = filePath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(lots, null, 2));
  fs.renameSync(tmp, file);
}
const clone = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)));

function cleanSkuList(input) {
  const list = Array.isArray(input) ? input : [];
  const seen = new Set();
  const out = [];
  for (const raw of list) {
    const sku = String(raw || "").trim();
    if (!SKU_RE.test(sku)) continue;
    if (seen.has(sku)) continue;
    seen.add(sku);
    out.push(sku);
    if (out.length >= MAX_MEMBERS) break;
  }
  return out;
}

function memberPhotoUrls(member) {
  const urls = [member?.image_url, ...(Array.isArray(member?.image_urls) ? member.image_urls : [])]
    .map((u) => String(u || "").trim())
    .filter((u) => /^https?:\/\//i.test(u));
  return [...new Set(urls)];
}

/** The photo order a listing or video uses: the group shot first, then every member's photos in member order. */
function lotPhotoOrder(lot, members) {
  const photos = [];
  if (lot.groupPhotoUrl) photos.push({ url: lot.groupPhotoUrl, role: "group", from: "group" });
  const memberBySku = new Map((Array.isArray(members) ? members : []).map((m) => [String(m?.sku || ""), m]));
  for (const sku of lot.memberSkus || []) {
    for (const url of memberPhotoUrls(memberBySku.get(sku))) {
      photos.push({ url, role: "member", from: sku });
    }
  }
  return photos;
}

/** Basic shape checks used before any lot is written. Returns { ok, errors[], value }. */
function validateLot(input, { requireMembers = true } = {}) {
  const errors = [];
  const title = String(input?.title || "").trim();
  if (!title) errors.push("title is required");
  else if (title.length > MAX_TITLE) errors.push(`title is ${title.length} chars; eBay's limit is ${MAX_TITLE}`);
  const price = Number(input?.price);
  if (!Number.isFinite(price) || price <= 0) errors.push("a lot price greater than 0 is required");
  const memberSkus = cleanSkuList(input?.memberSkus);
  if (requireMembers && memberSkus.length < 2) errors.push("a lot needs at least 2 member items");
  const groupPhotoUrl = input?.groupPhotoUrl != null ? String(input.groupPhotoUrl).trim() : "";
  if (groupPhotoUrl && !/^https:\/\//i.test(groupPhotoUrl)) errors.push("the group photo must be an https URL");
  return {
    ok: errors.length === 0,
    errors,
    value: { title, price: Number.isFinite(price) ? Math.round(price * 100) / 100 : null, memberSkus, groupPhotoUrl: groupPhotoUrl || null },
  };
}

function listLots(tenantId) {
  return clone(readAll().filter((l) => l && l.tenantId === tenantId)).sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
}

function getLot(tenantId, id) {
  const l = readAll().find((x) => x && x.tenantId === tenantId && x.id === id);
  return clone(l) || null;
}

function snapshot(lot) {
  return {
    title: lot.title,
    price: lot.price,
    memberSkus: [...(lot.memberSkus || [])],
    groupPhotoUrl: lot.groupPhotoUrl || null,
  };
}

/** Creates a lot. Callers must have already validated + blocked-item checked it. */
function createLot(tenantId, input) {
  const check = validateLot(input);
  if (!check.ok) return { ok: false, errors: check.errors };
  const lots = readAll();
  const lot = {
    id: `lot-${Date.now().toString(36)}-${crypto.randomBytes(3).toString("hex")}`,
    tenantId: String(tenantId),
    ...check.value,
    history: [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  lots.push(lot);
  writeAll(lots);
  return { ok: true, lot: clone(lot) };
}

/** Applies a patch {title?, price?, memberSkus?, groupPhotoUrl?} after validateLot; snapshots the previous state for Undo. */
function updateLot(tenantId, id, patch) {
  const lots = readAll();
  const idx = lots.findIndex((x) => x && x.tenantId === tenantId && x.id === id);
  if (idx === -1) return { ok: false, error: "Lot not found." };
  const current = lots[idx];
  const nextInput = {
    title: patch.title != null ? patch.title : current.title,
    price: patch.price != null ? patch.price : current.price,
    memberSkus: patch.memberSkus != null ? patch.memberSkus : current.memberSkus,
    groupPhotoUrl: patch.groupPhotoUrl != null ? patch.groupPhotoUrl : current.groupPhotoUrl,
  };
  const check = validateLot(nextInput);
  if (!check.ok) return { ok: false, errors: check.errors };
  const previous = snapshot(current);
  lots[idx] = {
    ...current,
    ...check.value,
    history: [previous, ...(Array.isArray(current.history) ? current.history : [])].slice(0, HISTORY),
    updatedAt: new Date().toISOString(),
  };
  writeAll(lots);
  return { ok: true, lot: clone(lots[idx]), previous };
}

/** Restores the most recent snapshot. Returns { ok, lot, restored } or an error. */
function undoLot(tenantId, id) {
  const lots = readAll();
  const idx = lots.findIndex((x) => x && x.tenantId === tenantId && x.id === id);
  if (idx === -1) return { ok: false, error: "Lot not found." };
  const current = lots[idx];
  const history = Array.isArray(current.history) ? [...current.history] : [];
  const last = history.shift();
  if (!last) return { ok: false, error: "Nothing to undo — this lot has no earlier saved state." };
  const before = snapshot(current);
  lots[idx] = { ...current, ...last, history: [before, ...history].slice(0, HISTORY), updatedAt: new Date().toISOString() };
  writeAll(lots);
  return { ok: true, lot: clone(lots[idx]), restored: last };
}

module.exports = { listLots, getLot, createLot, updateLot, undoLot, validateLot, cleanSkuList, memberPhotoUrls, lotPhotoOrder, MAX_TITLE, MAX_MEMBERS, SKU_RE };

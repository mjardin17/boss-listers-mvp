// lib/cardVault.js
// Customer-scoped trading-card vault. The existing synchronous JSON interface
// remains available to local development tools; authenticated server callers
// pass { userId, accessToken } and the same operations use Supabase PostgREST
// and the private card-vault Storage bucket.

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { emptyCardFields } = require("./cardFields");

const CONFIRMED = "confirmed";
const DEFAULT_VAULT_FILE = process.env.CARD_VAULT_FILE || path.join(process.cwd(), "data", "card-vault.json");
const STORAGE_BUCKET = process.env.CARD_VAULT_STORAGE_BUCKET || "card-vault";

function readFile(file = DEFAULT_VAULT_FILE) {
  if (!fs.existsSync(file)) return { version: 1, cards: [] };
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    throw new Error(`Card vault is corrupt: ${file}. It was left in place; fix or restore it by hand.`);
  }
  if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.cards)) {
    throw new Error(`Card vault has an unexpected shape: ${file}. It was left in place.`);
  }
  return parsed;
}

function writeFile(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
}

function supabaseConfig() {
  const url = String(process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || "").replace(/\/$/, "");
  const anonKey = process.env.SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) return null;
  return { url, anonKey };
}

function createVault(input = DEFAULT_VAULT_FILE) {
  if (input && typeof input === "object" && input.userId) {
    const config = supabaseConfig();
    if (!config) throw new Error("Supabase card vault is not configured");
    if (!input.accessToken) throw new Error("An authenticated access token is required for the customer vault");
    return {
      driver: "supabase",
      userId: String(input.userId),
      accessToken: String(input.accessToken),
      config,
      data: { version: 1, cards: [] },
    };
  }

  // Explicit file paths and no-argument CLI use are the local-dev fallback.
  const file = typeof input === "string" ? input : input?.file || DEFAULT_VAULT_FILE;
  return { driver: "json", file, data: readFile(file) };
}

function whole(value, label) {
  if (!Number.isInteger(value) || value < 0) throw new Error(`${label} must be a whole number of 0 or more`);
  return value;
}

function normalizeCardInput(input = {}) {
  const onHand = whole(input.onHand ?? 1, "onHand");
  const listed = whole(input.listed ?? 0, "listed");
  if (listed > onHand) throw new Error("listed copies cannot exceed copies on hand");
  const fields = { ...emptyCardFields(), ...(input.fields || {}) };
  const status = fields.identificationStatus ?? null;
  const needsReview = !fields.set || status !== CONFIRMED;
  const card = {
    id: input.id || `card-${crypto.randomUUID()}`,
    frontImage: input.frontImage ?? null,
    backImage: input.backImage ?? null,
    fields,
    location: input.location ?? "Unassigned",
    onHand,
    listed,
    needsReview,
    createdAt: input.createdAt || new Date().toISOString(),
  };
  if (input.frontCutout !== undefined) card.frontCutout = input.frontCutout;
  if (input.showcaseReelPath !== undefined) card.showcaseReelPath = input.showcaseReelPath;
  if (input.price !== undefined && input.price !== null) {
    const price = Number(input.price);
    if (!Number.isFinite(price) || price < 0) throw new Error("price must be a customer-entered number of 0 or more");
    card.price = price;
  }
  return card;
}

function toDatabaseRow(vault, card) {
  const row = {
    id: card.id,
    user_id: vault.userId,
    front_image_path: card.frontImage,
    back_image_path: card.backImage,
    front_cutout_path: card.frontCutout || null,
    fields: card.fields,
    location: card.location,
    on_hand: card.onHand,
    listed: card.listed,
    needs_review: card.needsReview,
    created_at: card.createdAt,
    showcase_reel_path: card.showcaseReelPath || null,
    price: Object.prototype.hasOwnProperty.call(card, "price") ? card.price : null,
  };
  return row;
}

function fromDatabaseRow(row) {
  if (!row) return null;
  const card = {
    id: row.id,
    frontImage: row.front_image_path || null,
    backImage: row.back_image_path || null,
    fields: { ...emptyCardFields(), ...(row.fields || {}) },
    location: row.location || "Unassigned",
    onHand: Number(row.on_hand ?? 1),
    listed: Number(row.listed ?? 0),
    needsReview: Boolean(row.needs_review),
    createdAt: row.created_at,
  };
  if (row.front_cutout_path) card.frontCutout = row.front_cutout_path;
  if (row.showcase_reel_path) card.showcaseReelPath = row.showcase_reel_path;
  // NULL means no customer-entered price. A market estimate is never copied here.
  if (row.price !== null && row.price !== undefined) card.price = Number(row.price);
  // Inventory product this card lists (added by 202612010002; absent until it runs).
  if (row.product_sku) card.productSku = row.product_sku;
  return card;
}

function assertRemoteVault(vault) {
  if (!vault || vault.driver !== "supabase" || !vault.userId || !vault.accessToken || !vault.config) {
    throw new Error("A customer-authenticated Supabase card vault is required");
  }
}

function supabaseHeaders(vault, extra = {}) {
  assertRemoteVault(vault);
  return {
    apikey: vault.config.anonKey,
    Authorization: `Bearer ${vault.accessToken}`,
    ...extra,
  };
}

async function tableRequest(vault, method, query, body, prefer) {
  const url = `${vault.config.url}/rest/v1/card_vault${query ? `?${query}` : ""}`;
  const headers = supabaseHeaders(vault, {
    "Content-Type": "application/json",
    ...(prefer ? { Prefer: prefer } : {}),
  });
  const response = await fetch(url, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  if (!response.ok) {
    const error = new Error(`Card vault request failed (${response.status})`);
    error.status = response.status;
    throw error;
  }
  return text ? JSON.parse(text) : null;
}

function encodeStoragePath(value) {
  const safe = String(value || "");
  if (!safe || safe.startsWith("/") || safe.split("/").some((part) => !part || part === "." || part === "..")) {
    throw new Error("Invalid vault storage path");
  }
  return safe.split("/").map(encodeURIComponent).join("/");
}

function assertOwnStoragePath(vault, storagePath) {
  assertRemoteVault(vault);
  const safe = String(storagePath || "");
  if (!safe.startsWith(`${vault.userId}/`)) throw new Error("Vault storage path is outside this customer folder");
  return encodeStoragePath(safe);
}

function storageObjectUrl(vault, storagePath, operation = "object") {
  const encoded = assertOwnStoragePath(vault, storagePath);
  return `${vault.config.url}/storage/v1/${operation}/${encodeURIComponent(STORAGE_BUCKET)}/${encoded}`;
}

async function uploadVaultObject(vault, storagePath, buffer, contentType) {
  const response = await fetch(storageObjectUrl(vault, storagePath), {
    method: "POST",
    headers: supabaseHeaders(vault, {
      "Content-Type": contentType || "application/octet-stream",
      "x-upsert": "true",
    }),
    body: buffer,
  });
  if (!response.ok) {
    const error = new Error(`Vault photo upload failed (${response.status})`);
    error.status = response.status;
    throw error;
  }
  return storagePath;
}

async function downloadVaultObject(vault, storagePath) {
  const response = await fetch(storageObjectUrl(vault, storagePath, "object/authenticated"), {
    headers: supabaseHeaders(vault),
  });
  if (!response.ok) {
    const error = new Error(`Vault photo download failed (${response.status})`);
    error.status = response.status;
    throw error;
  }
  return Buffer.from(await response.arrayBuffer());
}

async function createVaultSignedReadUrl(vault, storagePath, expiresIn = 3600, download = false) {
  const response = await fetch(storageObjectUrl(vault, storagePath, "object/sign"), {
    method: "POST",
    headers: supabaseHeaders(vault, { "Content-Type": "application/json" }),
    body: JSON.stringify({
      expiresIn: Math.min(3600, Math.max(60, Number(expiresIn) || 3600)),
      ...(download ? { download: String(download) } : {}),
    }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.signedURL) {
    const error = new Error(`Vault signed URL creation failed (${response.status})`);
    error.status = response.status;
    throw error;
  }
  return /^https?:\/\//i.test(data.signedURL) ? data.signedURL : `${vault.config.url}${data.signedURL}`;
}

async function deleteVaultObject(vault, storagePath) {
  const response = await fetch(storageObjectUrl(vault, storagePath), {
    method: "DELETE",
    headers: supabaseHeaders(vault),
  });
  if (!response.ok && response.status !== 404) {
    const error = new Error(`Vault photo cleanup failed (${response.status})`);
    error.status = response.status;
    throw error;
  }
}

function addCard(vault, input) {
  const card = normalizeCardInput(input);
  if (vault?.driver === "supabase") {
    const row = toDatabaseRow(vault, card);
    return tableRequest(vault, "POST", "", row, "return=representation")
      .then((rows) => fromDatabaseRow(Array.isArray(rows) ? rows[0] : rows));
  }
  vault.data.cards.push(card);
  writeFile(vault.file, vault.data);
  return card;
}

function getCard(vault, cardId) {
  if (vault?.driver === "supabase") {
    const query = new URLSearchParams({
      select: "*",
      id: `eq.${String(cardId)}`,
      user_id: `eq.${vault.userId}`,
      limit: "1",
    });
    return tableRequest(vault, "GET", query.toString()).then((rows) => fromDatabaseRow(rows?.[0]));
  }
  return vault.data.cards.find((card) => card.id === cardId) || null;
}

function getFirstCardWithPhoto(vault) {
  if (vault?.driver === "supabase") {
    return listCards(vault).then((cards) =>
      cards.find((card) => card.frontImage && !card.needsReview) ||
      cards.find((card) => card.frontImage) || null
    );
  }
  return (
    vault.data.cards.find((card) => card.frontImage && !card.needsReview) ||
    vault.data.cards.find((card) => card.frontImage) ||
    null
  );
}

function listCards(vault, filter = {}) {
  if (vault?.driver === "supabase") {
    const queryParams = new URLSearchParams({
      select: "*",
      user_id: `eq.${vault.userId}`,
      order: "created_at.desc",
    });
    if (filter.needsReview !== undefined) queryParams.set("needs_review", `eq.${filter.needsReview}`);
    if (filter.location !== undefined) queryParams.set("location", `eq.${filter.location}`);
    return tableRequest(vault, "GET", queryParams.toString()).then((rows) => (rows || []).map(fromDatabaseRow));
  }
  return vault.data.cards.filter((card) => {
    if (filter.needsReview !== undefined && card.needsReview !== filter.needsReview) return false;
    if (filter.location !== undefined && card.location !== filter.location) return false;
    return true;
  });
}

function updateCard(vault, cardId, patch = {}) {
  const allowed = {
    frontImage: "front_image_path",
    backImage: "back_image_path",
    frontCutout: "front_cutout_path",
    fields: "fields",
    location: "location",
    onHand: "on_hand",
    listed: "listed",
    needsReview: "needs_review",
    showcaseReelPath: "showcase_reel_path",
    price: "price",
    productSku: "product_sku",
  };
  const databasePatch = {};
  for (const [key, column] of Object.entries(allowed)) {
    if (Object.prototype.hasOwnProperty.call(patch, key)) {
      databasePatch[column] = key === "price" && (patch[key] === undefined || patch[key] === null)
        ? null
        : patch[key];
    }
  }
  if (patch.fields && (patch.needsReview === undefined)) {
    databasePatch.needs_review = !patch.fields.set || patch.fields.identificationStatus !== CONFIRMED;
  }

  if (vault?.driver === "supabase") {
    const query = new URLSearchParams({ id: `eq.${String(cardId)}`, user_id: `eq.${vault.userId}` });
    return tableRequest(vault, "PATCH", query.toString(), databasePatch, "return=representation")
      .then((rows) => fromDatabaseRow(rows?.[0]));
  }
  const card = vault.data.cards.find((item) => item.id === cardId);
  if (!card) return null;
  Object.assign(card, patch);
  if (patch.fields && patch.needsReview === undefined) {
    card.needsReview = !patch.fields.set || patch.fields.identificationStatus !== CONFIRMED;
  }
  if (Object.prototype.hasOwnProperty.call(patch, "price")) {
    if (patch.price === undefined || patch.price === null) delete card.price;
    else {
      const price = Number(patch.price);
      if (!Number.isFinite(price) || price < 0) throw new Error("price must be a customer-entered number of 0 or more");
      card.price = price;
    }
  }
  writeFile(vault.file, vault.data);
  return card;
}

function titleOf(fields = {}) {
  const parts = [fields.year, fields.set, fields.player].filter(Boolean);
  const number = fields.cardNumber ? ` #${fields.cardNumber}` : "";
  return `${parts.join(" ")}${number}`.trim();
}

function exportFeed(vault) {
  const toFeed = (cards) => cards
    .filter((card) => card.onHand - card.listed > 0)
    .map((card) => ({
      sku: card.id,
      title: titleOf(card.fields),
      quantity: card.onHand - card.listed,
      location: card.location,
      needsReview: card.needsReview,
    }));
  const cards = listCards(vault);
  return cards && typeof cards.then === "function" ? cards.then(toFeed) : toFeed(cards);
}

module.exports = {
  createVault,
  addCard,
  listCards,
  getCard,
  getFirstCardWithPhoto,
  updateCard,
  exportFeed,
  uploadVaultObject,
  downloadVaultObject,
  createVaultSignedReadUrl,
  deleteVaultObject,
  DEFAULT_VAULT_FILE,
  STORAGE_BUCKET,
};

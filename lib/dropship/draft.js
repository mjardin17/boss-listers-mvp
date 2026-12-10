// lib/dropship/draft.js
// A dropship import becomes an unlisted DRAFT. The sell price stays 0
// (unset). Quantity stays 0 because the supplier holds the stock.
// published stays false. Nothing in this file lists, posts, or orders.

const { money } = require("./score");

const NEW_COLUMNS = ["dropship", "supplier_name", "supplier_url", "supplier_item_id", "supplier_price", "supplier_stock_state", "supplier_checked_at", "suggested_price", "supplier_variants"];

function httpsList(values) {
  const out = [];
  for (const value of values || []) {
    if (typeof value === "string" && /^https:\/\//i.test(value) && !out.includes(value)) out.push(value);
  }
  return out;
}

function buyPrice(offer) {
  const n = Number(offer && offer.price);
  if (!Number.isFinite(n) || n < 0) return null;
  return money(n);
}

function draftNotes(offer, buy) {
  const lines = ["OUTPOST DROPSHIP DRAFT. Not listed. The sell price is not set. Nothing was ordered."];
  if (offer.supplier) lines.push(`Supplier: ${offer.supplier}`);
  if (offer.url) lines.push(`Supplier URL: ${offer.url}`);
  if (offer.id) lines.push(`Supplier ID: ${offer.id}`);
  if (buy != null) lines.push(`Supplier price: $${buy.toFixed(2)}`);
  else lines.push("Supplier price: not shown on the source.");
  if (offer.stockState) lines.push(`Supplier stock: ${offer.stockState}`);
  const variants = (offer.variants || []).map((v) => v && v.name).filter(Boolean);
  if (variants.length) lines.push(`Variants: ${variants.slice(0, 12).join(", ")}`);
  return lines.join("\n").slice(0, 4000);
}

function buildDropshipDraft(offer, { tenantId, now = Date.now(), sku } = {}) {
  const title = String(offer && offer.title || "").replace(/\s+/g, " ").trim();
  if (!title) return { ok: false, error: "The supplier had no product name, so nothing was saved." };
  if (!tenantId) return { ok: false, error: "tenantId is required" };
  const buy = buyPrice(offer);
  const images = httpsList(offer.images || (offer.image ? [offer.image] : []));
  const variants = (offer.variants || []).filter((v) => v && v.name).slice(0, 30).map((v) => ({
    name: String(v.name).slice(0, 200),
    price: Number.isFinite(Number(v.price)) ? money(v.price) : null,
    sku: v.sku ? String(v.sku).slice(0, 80) : null,
    stockState: v.stockState || null,
  }));
  const row = {
    tenant_id: tenantId,
    sku: sku || `OD-${now.toString(36).toUpperCase()}`,
    title: title.slice(0, 255),
    description: draftNotes(offer, buy),
    price: 0,
    cost: buy,
    quantity: 0,
    condition: "New",
    image_url: images[0] || null,
    image_urls: images.length ? images : null,
    status: "draft",
    source: "manual",
    published: false,
    approved_at: null,
    dropship: true,
    supplier_name: offer.supplier || null,
    supplier_url: offer.url || null,
    supplier_item_id: offer.id ? String(offer.id) : null,
    supplier_price: buy,
    supplier_stock_state: offer.stockState || null,
    supplier_checked_at: null,
    suggested_price: null,
    supplier_variants: variants.length ? variants : null,
  };
  return { ok: true, row, publishes: false, lists: false, setsSellPrice: false, placesOrder: false };
}

function legacyDraftRow(row) {
  const copy = { ...row };
  for (const key of NEW_COLUMNS) delete copy[key];
  return copy;
}

module.exports = { buildDropshipDraft, legacyDraftRow, NEW_COLUMNS, draftNotes };

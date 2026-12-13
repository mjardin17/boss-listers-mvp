"use strict";
// lib/costs.js
// Pure helpers for the "fill in item costs" screen: which products still need
// a cost, parsing a SKU,cost CSV, matching rows to products, and suggesting a
// cost from what sourcing records already say was paid. No network, no database.
//
// Cost lives in the existing products.cost column (added by the
// 202611220001_products_cost_images migration) — no new column is needed.

const { parseCost } = require("./stockList");

const num = (v, d = null) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
};
const clean = (v) => String(v == null ? "" : v).trim();

/** Products with no cost recorded, sorted by price ascending (cheapest first). */
function missingCostProducts(products) {
  return products
    .filter((p) => p.cost == null || p.cost === "")
    .sort((a, b) => num(a.price, 0) - num(b.price, 0));
}

/** Parse a SKU,cost CSV. Header row required: sku,cost (case-insensitive).
 * Blank lines are ignored. Every row reports whether it parsed and why not. */
function parseCostCsv(text) {
  const lines = String(text || "")
    .split(/\r?\n/)
    .map(clean)
    .filter((l) => l.length > 0);
  if (!lines.length) return { ok: false, error: "The CSV is empty." };

  const header = lines[0]
    .split(",")
    .map(clean)
    .map((h) => h.toLowerCase());
  const skuIdx = header.indexOf("sku");
  const costIdx = header.indexOf("cost");
  if (skuIdx < 0 || costIdx < 0)
    return { ok: false, error: 'The CSV needs a header row: sku,cost' };

  const rows = [];
  for (let i = 1; i < lines.length; i += 1) {
    const cells = lines[i].split(",");
    const line = i + 1;
    const sku = clean(cells[skuIdx]);
    const costText = clean(cells[costIdx]);
    if (!sku) {
      rows.push({ line, sku: "", cost: null, ok: false, error: "SKU is blank" });
      continue;
    }
    const parsed = parseCost(costText);
    if (!parsed.ok) {
      rows.push({ line, sku, cost: null, ok: false, error: parsed.error });
      continue;
    }
    rows.push({ line, sku, cost: parsed.cost, ok: true, error: null });
  }
  return { ok: true, rows };
}

/** Match parsed CSV rows to the tenant's products by SKU (case-insensitive).
 * Returns { matched: [{...row, product, previousCost}], unmatched: [{...row, reason}] }. */
function matchCostCsv(rows, products) {
  const bySku = new Map();
  for (const p of products || []) bySku.set(String(p.sku || "").toLowerCase(), p);

  const matched = [];
  const unmatched = [];
  for (const row of rows) {
    if (!row.ok) {
      unmatched.push({ ...row, reason: row.error });
      continue;
    }
    const product = bySku.get(String(row.sku).toLowerCase());
    if (!product) {
      unmatched.push({ ...row, reason: `No product with SKU "${row.sku}"` });
      continue;
    }
    matched.push({ ...row, sku: product.sku, product, previousCost: product.cost });
  }
  return { matched, unmatched };
}

/** Suggest a cost for a product from sourcing buy-list records (what was
 * already paid). Matches by SKU first, then by item title. Returns
 * { cost, source } or null when nothing is known. */
function suggestCostFor(product, buyList) {
  const skuKey = String(product.sku || "").toLowerCase().trim();
  const titleKey = String(product.title || "").toLowerCase().trim();
  let best = null;
  for (const item of buyList || []) {
    const itemSku = String(item.sku || "").toLowerCase().trim();
    const itemTitle = String(item.title || "").toLowerCase().trim();
    if (!itemSku && !itemTitle) continue;
    const matches =
      (itemSku && skuKey && itemSku === skuKey) ||
      (itemTitle && titleKey && itemTitle === titleKey);
    if (!matches) continue;
    const cost = num(item.price, null);
    if (cost == null || cost < 0) continue;
    if (best === null || cost < best.cost) best = { cost, source: item.source || "sourcing record" };
  }
  return best;
}

module.exports = { missingCostProducts, parseCostCsv, matchCostCsv, suggestCostFor };

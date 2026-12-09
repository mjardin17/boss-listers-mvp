// lib/dropship/dashboard.js
// One row per dropship product per store it is actually on. Unknown
// prices, suppliers, and stock stay null so the page can leave them blank.

const { money } = require("./score");

const STORE_LABELS = {
  ebay: "eBay",
  tiktok_shop: "TikTok Shop",
  facebook: "Facebook (jardinsoutpost)",
  instagram: "Instagram (jardinsoutpost)",
  cloudflare_shop: "Cloudflare shop",
};

function normMarket(value) {
  return String(value || "").toLowerCase().replace(/[\s-]+/g, "_");
}

function storesFor(product, listings) {
  const mine = (listings || []).filter((row) => row && row.sku && product.sku && String(row.sku) === String(product.sku));
  const markets = new Set(mine.map((row) => normMarket(row.marketplace)));
  const stores = [];
  if (product.ebay_listing_id || markets.has("ebay")) stores.push("ebay");
  if (markets.has("tiktok_shop") || markets.has("tiktok")) stores.push("tiktok_shop");
  if (markets.has("facebook")) stores.push("facebook");
  if (markets.has("instagram")) stores.push("instagram");
  if (product.status === "active" && product.published === true) stores.push("cloudflare_shop");
  return stores;
}

function knownMoney(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? money(n) : null;
}

function buyOf(product) {
  const supplier = knownMoney(product.supplier_price);
  if (supplier != null) return supplier;
  if (product.dropship === true) return knownMoney(product.cost);
  return null;
}

function sellOf(product, listing) {
  const listed = listing && Number(listing.listed_price);
  if (Number.isFinite(listed) && listed > 0) return money(listed);
  const price = Number(product.price);
  return Number.isFinite(price) && price > 0 ? money(price) : null;
}

function listingFor(product, storeId, listings) {
  const aliases = storeId === "tiktok_shop" ? ["tiktok_shop", "tiktok"] : [storeId];
  return (listings || []).find((row) => row && row.sku === product.sku && aliases.includes(normMarket(row.marketplace)) && row.status !== "ended");
}

function rowFor(product, storeId, listings) {
  const buy = buyOf(product);
  const sell = sellOf(product, storeId ? listingFor(product, storeId, listings) : null);
  const margin = buy != null && sell != null ? money(sell - buy) : null;
  return {
    sku: product.sku || "",
    product: product.title || "",
    store: storeId ? STORE_LABELS[storeId] || "" : "",
    storeId: storeId || "",
    supplier: product.supplier_name || "",
    supplierUrl: product.supplier_url || "",
    buyPrice: buy,
    sellPrice: sell,
    margin,
    marginPercent: margin != null && sell ? money((margin / sell) * 100) : null,
    stockState: product.supplier_stock_state || "",
    status: product.status || "",
  };
}

function dashboardRows({ products = [], listings = [] } = {}) {
  const rows = [];
  for (const product of products) {
    if (!product || product.dropship !== true) continue;
    const stores = storesFor(product, listings);
    if (!stores.length) rows.push(rowFor(product, "", listings));
    else for (const storeId of stores) rows.push(rowFor(product, storeId, listings));
  }
  return rows;
}

module.exports = { dashboardRows, storesFor, STORE_LABELS };

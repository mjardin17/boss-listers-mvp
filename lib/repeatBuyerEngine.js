"use strict";
const crypto = require("node:crypto");

function clean(value) { return String(value ?? "").trim(); }
function fold(value) { return clean(value).toLowerCase().replace(/\s+/g, " "); }
function marketplaceKey(value) {
  const name = fold(value).replace(/[\s-]+/g, "_");
  if (["facebook_page", "facebook_marketplace", "fb_marketplace", "messenger"].includes(name)) return "facebook";
  if (["tiktok", "tiktokshop"].includes(name)) return "tiktok_shop";
  return name;
}

/** Stable, tenant-scoped pseudonymous identity. Never use buyer names alone as keys. */
function buyerKeyHash(order, secret) {
  const marketplace = marketplaceKey(order?.marketplace || order?.source);
  const email = fold(order?.buyer_email || order?.buyerEmail || order?.raw_data?.buyer?.email || "");
  const buyerId = fold(order?.buyer_id || order?.buyerId || order?.raw_data?.buyer?.userId || "");
  if (!marketplace || !secret || (!email && !buyerId)) return null;
  // A verified email can enforce the weekly cap across stores. Marketplace-only
  // account ids remain namespaced so unrelated platforms do not collide.
  const identity = email ? `email:${email}` : `account:${marketplace}:${buyerId}`;
  return crypto.createHmac("sha256", String(secret)).update(identity).digest("hex");
}

function isExplicitOptOut(value) {
  return value === true || value === 1 || /^(true|yes|1|opt.?out|unsubscribed|do not contact)$/i.test(String(value ?? "").trim());
}
function isExplicitNoConsent(value) {
  return value === false || value === 0 || /^(false|no|0|none|not granted)$/i.test(String(value ?? "").trim());
}
function orderHasOptOut(order) {
  const visit = (value) => {
    if (typeof value === "string") {
      try { value = JSON.parse(value); } catch { return false; }
    }
    if (!value || typeof value !== "object") return false;
    for (const [key, child] of Object.entries(value)) {
      const name = key.toLowerCase().replace(/[^a-z]/g, "");
      if (/(optout|optedout|unsubscribe|donotcontact|suppressmarketing)/.test(name) && isExplicitOptOut(child)) return true;
      if (/(marketingconsent|promotionalconsent|emailmarketing|marketingoptin|promotionaloptin)/.test(name) && isExplicitNoConsent(child)) return true;
      if (visit(child)) return true;
    }
    return false;
  };
  return visit(order?.raw_data) || visit(order?.rawData) || isExplicitOptOut(order?.buyer_opt_out) || isExplicitNoConsent(order?.marketing_consent);
}

function messageHasOptOut(message) {
  const text = clean(message?.body || message?.text || message);
  return /^(?:stop|unsubscribe|opt\s+me\s+out|remove\s+me\s+from(?:\s+your)?\s+(?:list|messages?))\s*[.!]*$/i.test(text) || /\b(?:do not|don't)\s+(?:contact|message|text|email)\s+me\b/i.test(text) || /\b(?:please\s+)?stop\s+(?:messaging|contacting|texting|emailing)\s+me\b/i.test(text) || /\bplease\s+unsubscribe\b/i.test(text);
}

function itemProduct(item, productsBySku) {
  return productsBySku.get(fold(item?.sku || item?.product_sku)) || {};
}
function sizeFrom(item, product) {
  const explicit = clean(item?.size || item?.variant_size || product?.size || product?.variant_size);
  if (explicit) return explicit.slice(0, 40);
  const text = `${item?.title || item?.product_title || ""} ${product?.title || ""}`;
  const m = text.match(/\b(?:size\s*)?(XXS|XS|S|M|L|XL|XXL|XXXL|EXTRA\s?SMALL|SMALL|MEDIUM|LARGE|EXTRA\s?LARGE|\d{1,2}(?:\.\d)?(?:\s?(?:in|inch|cm))?|\d{1,2}\s?(?:W|Y|T))\b/i);
  return m ? m[1].toUpperCase().replace(/\s+/g, "") : "";
}
function categoryOf(item, product) { return clean(item?.category || product?.category || item?.product_category).slice(0, 80); }
function brandOf(item, product) {
  const explicit = clean(item?.brand || product?.brand || item?.manufacturer || product?.manufacturer);
  if (explicit) return explicit.slice(0, 80);
  const source = `${item?.title || item?.product_title || ""} ${product?.title || ""} ${item?.description || ""} ${product?.description || ""}`;
  const labeled = source.match(/\b(?:brand|maker|manufacturer)\s*[:=-]\s*([A-Za-z0-9][A-Za-z0-9 .&'-]{1,60})/i) || source.match(/\bby\s+([A-Z][A-Za-z0-9&'-]{1,40})\b/);
  return labeled ? clean(labeled[1]).replace(/[.,;].*$/, "").slice(0, 80) : "";
}
function priceOf(item) {
  const unit = Number(item?.unit_price ?? item?.price);
  if (Number.isFinite(unit) && unit > 0) return unit;
  const subtotal = Number(item?.subtotal);
  const quantity = Math.max(1, Number(item?.quantity) || 1);
  return Number.isFinite(subtotal) && subtotal > 0 ? subtotal / quantity : null;
}

function buildRepeatBuyerProfiles({ orders = [], products = [], secret, minimumOrders = 2 } = {}) {
  const productsBySku = new Map(products.map((product) => [fold(product.sku), product]));
  const grouped = new Map();
  for (const order of orders) {
    const status = fold(order.order_status || order.status);
    if (/cancel|refund|void|failed|pending|unpaid|draft|incomplete/.test(status)) continue;
    const hash = buyerKeyHash(order, secret);
    if (!hash) continue;
    const marketplace = marketplaceKey(order.marketplace || order.source);
    const key = hash;
    const group = grouped.get(key) || { keyHash: hash, marketplace, marketplaces: new Set(), orders: new Map(), buyerLabel: clean(order.buyer_name || order.buyerName || "Repeat customer").slice(0, 100), categories: new Map(), brands: new Map(), sizes: new Map(), prices: [] };
    group.marketplaces.add(marketplace);
    const rawOrderId = clean(order.marketplace_order_id || order.id);
    const orderId = `${marketplace}:${rawOrderId}`;
    if (!rawOrderId || group.orders.has(orderId)) continue;
    group.orders.set(orderId, true);
    for (const item of order.order_items || order.items || []) {
      const product = itemProduct(item, productsBySku);
      const category = categoryOf(item, product);
      const brand = brandOf(item, product);
      const size = sizeFrom(item, product);
      if (category) group.categories.set(category, (group.categories.get(category) || 0) + 1);
      if (brand) group.brands.set(brand, (group.brands.get(brand) || 0) + 1);
      if (size) group.sizes.set(size, (group.sizes.get(size) || 0) + 1);
      const price = priceOf(item);
      if (price != null) group.prices.push(price);
    }
    grouped.set(key, group);
  }
  return [...grouped.values()].filter((group) => group.orders.size >= minimumOrders).map((group) => ({
    keyHash: group.keyHash,
    marketplace: group.marketplace,
    marketplaces: [...group.marketplaces],
    buyerLabel: group.buyerLabel,
    orderCount: group.orders.size,
    categories: [...group.categories.keys()],
    brands: [...group.brands.keys()],
    sizes: [...group.sizes.keys()],
    priceRange: group.prices.length ? { min: Math.round(Math.min(...group.prices) * 100) / 100, max: Math.round(Math.max(...group.prices) * 100) / 100 } : null,
  }));
}

function isListedRecently(product, now = Date.now(), lookbackDays = 7) {
  if (!product || product.status !== "active" || Number(product.quantity) <= 0 || product.published === false) return false;
  const listedAt = product.listed_at || product.published_at || product.created_at;
  const time = Date.parse(listedAt || "");
  return Number.isFinite(time) && time <= now && time >= now - lookbackDays * 86400000 &&
    (product.published === true || product.ebay_listing_id || product.marketplace_listing_id || product.listing_id || product.listed_at || product.published_at);
}
function matchProfileToStock(profile, product) {
  const pCategory = fold(product.category);
  const pBrand = fold(product.brand || product.manufacturer);
  const pSize = fold(product.size || product.variant_size) || sizeFrom({}, product).toLowerCase();
  const matches = [];
  if (profile.categories.some((value) => fold(value) === pCategory) && pCategory) matches.push("category");
  if (profile.brands.some((value) => fold(value) === pBrand) && pBrand) matches.push("brand");
  if (profile.sizes.some((value) => fold(value) === pSize) && pSize) matches.push("size");
  if (!matches.length) return null;
  const price = Number(product.price);
  if (profile.priceRange && (!Number.isFinite(price) || price < profile.priceRange.min * 0.8 || price > profile.priceRange.max * 1.2)) return null;
  return { score: matches.length, matchedOn: matches, product };
}
function findMatchingStock(profiles, products, { now = Date.now(), lookbackDays = 7, weeklyDrafts = new Set(), optedOutKeys = new Set() } = {}) {
  const eligible = products.filter((product) => isListedRecently(product, now, lookbackDays));
  const matches = [];
  for (const profile of profiles) {
    const key = `${profile.marketplace}:${profile.keyHash}`;
    if (weeklyDrafts.has(profile.keyHash) || weeklyDrafts.has(key) || optedOutKeys.has(profile.keyHash) || optedOutKeys.has(key)) continue;
    const best = eligible.map((product) => matchProfileToStock(profile, product)).filter(Boolean).sort((a, b) => b.score - a.score || Date.parse(b.product.listed_at || b.product.created_at || "") - Date.parse(a.product.listed_at || a.product.created_at || ""))[0];
    if (best) matches.push({ ...profile, product: best.product, matchedOn: best.matchedOn });
  }
  return matches;
}

function draftRepeatBuyerMessage(match) {
  const name = clean(match.buyerLabel);
  const product = match.product;
  const title = clean(product.title || product.sku).slice(0, 140);
  const price = Number(product.price);
  const greeting = name && name !== "Repeat customer" ? `Hi ${name},` : "Hi,";
  const preference = [match.brands?.[0], match.categories?.[0], match.sizes?.[0] ? `size ${match.sizes[0]}` : ""].filter(Boolean).slice(0, 2).join(" ");
  const personal = preference ? ` Since you’ve bought ${preference} items from us before,` : " Based on your past purchases,";
  const priceText = Number.isFinite(price) && price > 0 ? ` It is listed at $${price.toFixed(2)}.` : "";
  return `${greeting}${personal} I thought you might like this new ${title}.${priceText} If it interests you, you can find it in our ${match.marketplace} shop. No pressure either way.`;
}
function mondayWeekStart(date = new Date()) {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() - day + 1);
  return d.toISOString().slice(0, 10);
}

module.exports = { buyerKeyHash, orderHasOptOut, messageHasOptOut, buildRepeatBuyerProfiles, isListedRecently, matchProfileToStock, findMatchingStock, draftRepeatBuyerMessage, mondayWeekStart };

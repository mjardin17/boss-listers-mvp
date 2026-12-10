// lib/dropship/htmlProduct.js
// Reads a product page that was already fetched. Title, price, photos and
// variants come only from JSON-LD or Open Graph. No fallback name is invented.

const { extractMeta, parsePrice } = require("../ads4now/urlIngest");

function jsonLdBlocks(html) {
  const out = [];
  const matches = String(html || "").matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi);
  for (const match of matches) {
    try {
      const parsed = JSON.parse(match[1].trim());
      const items = Array.isArray(parsed) ? parsed : [parsed];
      for (const item of items) {
        if (item && item["@graph"] && Array.isArray(item["@graph"])) out.push(...item["@graph"]);
        else if (item) out.push(item);
      }
    } catch {
      // A broken block is skipped. It is not turned into a product.
    }
  }
  return out;
}

function isProduct(node) {
  const type = node && node["@type"];
  const types = Array.isArray(type) ? type : [type];
  return types.some((t) => String(t || "").toLowerCase() === "product");
}

function availabilityState(value) {
  const text = String(value || "");
  if (/OutOfStock|SoldOut|Discontinued/i.test(text)) return "out_of_stock";
  if (/InStock|LimitedAvailability|OnlineOnly|PreOrder/i.test(text)) return "in_stock";
  return null;
}

function offerPrice(offer) {
  if (!offer || typeof offer !== "object") return null;
  const raw = offer.price ?? offer.lowPrice ?? (offer.priceSpecification && offer.priceSpecification.price);
  const price = parsePrice(raw);
  return Number.isFinite(price) ? price : null;
}

function photosFrom(node, meta) {
  const list = [];
  const push = (value) => {
    const url = Array.isArray(value) ? value[0] : value;
    const text = url && typeof url === "object" ? url.url || url.contentUrl : url;
    if (typeof text === "string" && /^https:\/\//i.test(text) && !list.includes(text)) list.push(text);
  };
  push(node && node.image);
  if (Array.isArray(node && node.image)) node.image.forEach(push);
  push(meta["og:image:secure_url"]);
  push(meta["og:image"]);
  push(meta["twitter:image"]);
  return list;
}

function variantsFrom(node) {
  const raw = node && (node.hasVariant || node.model);
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const variants = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const name = String(item.name || "").replace(/\s+/g, " ").trim();
    if (!name) continue;
    const offers = item.offers || {};
    const offer = Array.isArray(offers) ? offers[0] : offers;
    variants.push({
      name: name.slice(0, 200),
      price: offerPrice(offer),
      sku: item.sku ? String(item.sku).slice(0, 80) : null,
      stockState: availabilityState(offer && offer.availability),
    });
  }
  return variants;
}

function productFromHtml(html, pageUrl) {
  const { meta, pageTitle } = extractMeta(String(html || ""));
  const product = jsonLdBlocks(html).find(isProduct) || null;
  const offers = product && product.offers;
  const offer = Array.isArray(offers) ? offers.find((row) => offerPrice(row) != null) || offers[0] : offers;
  const title = String((product && product.name) || meta["og:title"] || meta["twitter:title"] || pageTitle || "")
    .replace(/\s+/g, " ")
    .trim()
    .split(/\s[|–—]\s/)[0]
    .trim();
  if (!title) return { ok: false, reason: "The page had no product name" };
  const ogPrice = parsePrice(meta["og:price:amount"] || meta["product:price:amount"]);
  const price = offerPrice(offer);
  const shippingCost = offer && offer.shippingDetails ? offerPrice(offer.shippingDetails.shippingRate) : null;
  return {
    ok: true,
    title: title.slice(0, 255),
    price: price != null ? price : (Number.isFinite(ogPrice) ? ogPrice : null),
    currency: (offer && (offer.priceCurrency || offer.pricecurrency)) || meta["og:price:currency"] || null,
    images: photosFrom(product, meta),
    variants: product ? variantsFrom(product) : [],
    stockState: availabilityState(offer && offer.availability),
    sku: product && product.sku ? String(product.sku) : null,
    singleUnit: null,
    freeShipping: shippingCost === 0 ? true : null,
    shippingCost,
    url: pageUrl || null,
  };
}

module.exports = { productFromHtml, availabilityState, jsonLdBlocks };

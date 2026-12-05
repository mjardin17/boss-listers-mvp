// lib/googleMerchantFeed.js
// CSV product feed for Google Merchant Center, built from live inventory rows.
// Pure: no network. An item Google would reject for a missing fact is left out
// and reported. Size, color, gender, and age group are copied only when the
// listing already has them. There is no GTIN, so identifier_exists is "no".

const { metaCondition } = require("./metaFeed");

const GOOGLE_COLUMNS = [
  "id", "title", "description", "link", "image_link", "availability", "price",
  "condition", "brand", "identifier_exists", "product_type", "shipping",
  "color", "size", "gender", "age_group",
];
const TITLE_MAX = 150;
const DESCRIPTION_MAX = 5000;
const APPAREL = /\b(jeans?|pants|denim|shirts?|dresses?|shoes?|apparel|clothing|jackets?|hoodies?|sweaters?|skirts?)\b/i;
const GENDERS = new Set(["male", "female", "unisex"]);
const AGE_GROUPS = new Set(["newborn", "infant", "toddler", "kids", "adult"]);

function cell(value) {
  let text = String(value ?? "").replace(/\s+/g, " ").trim();
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return /[",]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function plain(text) {
  return String(text || "")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/\s+/g, " ")
    .trim();
}

function ownPageUrl(url) {
  let parsed;
  try { parsed = new URL(String(url)); } catch { throw new Error(`product link is not a web address: ${url}`); }
  if (parsed.protocol !== "https:") throw new Error("product links must be https");
  if (/(^|\.)ebay\.[a-z.]+$/i.test(parsed.hostname)) throw new Error("product links must be pages on your own website, not eBay");
  return parsed.toString();
}

function httpUrl(value) {
  try {
    const parsed = new URL(String(value || ""));
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return "";
    return parsed.toString();
  } catch {
    return "";
  }
}

function shippingCell(product) {
  const cost = Number(product.shipping_cost);
  if (product.shipping_type === "free" || cost === 0) return "US:::0.00 USD";
  if (Number.isFinite(cost) && cost > 0) return `US:::${cost.toFixed(2)} USD`;
  return "";
}

function allowedFact(value, allowed) {
  const text = String(value || "").trim().toLowerCase();
  if (!text || (allowed && !allowed.has(text))) return "";
  return text;
}

/**
 * @param {object[]} products
 * @param {{ productUrl: (p: object) => string, brand: string, currency?: string }} options
 * @returns {{ csv: string, included: number, skipped: { sku: string, why: string }[] }}
 */
function buildGoogleMerchantFeed(products, { productUrl, brand, currency = "USD" }) {
  const storeBrand = String(brand || "").trim();
  if (!storeBrand) throw new Error("brand is required");
  const lines = [GOOGLE_COLUMNS.join(",")];
  const skipped = [];

  for (const p of products || []) {
    const title = plain(p.title);
    const price = Number(p.price);
    const condition = metaCondition(p.condition);
    const image = httpUrl(p.image_url);
    const apparel = APPAREL.test(`${p.category || ""} ${title}`);
    const color = plain(p.color).slice(0, 100);
    const size = plain(p.size).slice(0, 100);
    const gender = allowedFact(p.gender, GENDERS);
    const ageGroup = allowedFact(p.age_group || p.ageGroup, AGE_GROUPS);
    let why = null;
    if (!image) why = "no photo";
    else if (!(price > 0)) why = "no price";
    else if (!condition) why = `condition "${p.condition}" is not new, used or refurbished`;
    else if (!title) why = "no name";
    else if (apparel && (!color || !size || !gender || !ageGroup)) {
      why = "apparel needs color, size, gender, and age group from the listing";
    }

    let link = "";
    if (!why) {
      try { link = ownPageUrl(productUrl(p)); }
      catch (err) { why = err.message; }
    }
    if (why) {
      skipped.push({ sku: p.sku, why });
      continue;
    }

    const description = plain(p.description).slice(0, DESCRIPTION_MAX) || title;
    lines.push([
      p.sku,
      title.slice(0, TITLE_MAX),
      description,
      link,
      image,
      Number(p.available) > 0 ? "in_stock" : "out_of_stock",
      `${price.toFixed(2)} ${currency}`,
      condition,
      storeBrand,
      "no",
      plain(p.category).slice(0, 750),
      shippingCell(p),
      apparel ? color : "",
      apparel ? size : "",
      apparel ? gender : "",
      apparel ? ageGroup : "",
    ].map(cell).join(","));
  }

  return { csv: `${lines.join("\n")}\n`, included: lines.length - 1, skipped };
}

module.exports = { buildGoogleMerchantFeed, GOOGLE_COLUMNS };

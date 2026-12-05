// lib/catalogItems.js
// Turns product rows into the shape both catalog feeds read.
// Inactive rows are counted and left out. Rows with no store slug are skipped
// with a reason, because Merchant Center and Meta both need the item's own page.

function toCatalogProduct(row) {
  return {
    sku: row.sku,
    slug: row.slug || "",
    title: row.title || "",
    description: row.description || "",
    price: row.price,
    image_url: row.image_url || "",
    condition: row.condition || "",
    available: Number(row.quantity) || 0,
    category: row.category || "",
    shipping_cost: row.shipping_cost,
    shipping_type: row.shipping_type || null,
    color: row.color || null,
    size: row.size || null,
    gender: row.gender || null,
    age_group: row.age_group || row.ageGroup || null,
  };
}

/**
 * @param {object[]} rows
 * @returns {{ products: object[], skipped: { sku: string, why: string }[], omittedInactive: number }}
 */
function partitionCatalog(rows) {
  const products = [];
  const skipped = [];
  let omittedInactive = 0;
  for (const row of rows || []) {
    const status = String(row.status || "active").toLowerCase();
    if (status !== "active") {
      omittedInactive += 1;
      continue;
    }
    const product = toCatalogProduct(row);
    if (!product.slug) {
      skipped.push({ sku: product.sku, why: "no product page" });
      continue;
    }
    products.push(product);
  }
  return { products, skipped, omittedInactive };
}

function storeOrigin(env = process.env) {
  const raw = env.STORE_PUBLIC_URL || "https://jardinsoutpost.pages.dev";
  try {
    const url = new URL(raw);
    if (url.protocol === "https:") return url.origin;
  } catch { /* fall through */ }
  return "https://jardinsoutpost.pages.dev";
}

function productPageUrl(product, origin) {
  return `${origin}/product/${encodeURIComponent(product.slug)}`;
}

module.exports = { toCatalogProduct, partitionCatalog, storeOrigin, productPageUrl };

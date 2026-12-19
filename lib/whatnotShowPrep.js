const { assertListable } = require("./listingGuards");

function median(values) {
  const numbers = (values || []).map(Number).filter((value) => Number.isFinite(value) && value > 0).sort((a, b) => a - b);
  if (!numbers.length) return null;
  const middle = Math.floor(numbers.length / 2);
  const value = numbers.length % 2 ? numbers[middle] : (numbers[middle - 1] + numbers[middle]) / 2;
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function ageDays(createdAt, nowMs) {
  const created = Date.parse(createdAt || "");
  return Number.isFinite(created) ? Math.max(0, Math.floor((nowMs - created) / 86400000)) : 0;
}

/**
 * Rank saleable on-hand inventory for a Whatnot show. Demand is derived only
 * from recorded paid order items. A starting bid is the median of real sold
 * prices for that SKU, falling back only to a positive stored sold_price.
 */
function prepareShowItems({ products = [], orders = [], orderItems = [], followers = [], now = Date.now(), limit = 30 } = {}) {
  const nowMs = typeof now === "number" ? now : new Date(now).getTime();
  const orderById = new Map((orders || []).map((order) => [String(order.id), order]));
  const paidSalesBySku = new Map();
  const paidCountBySku = new Map();
  const salesCutoff = nowMs - 90 * 86400000;
  for (const item of orderItems || []) {
    const order = orderById.get(String(item.order_id));
    const orderCreated = Date.parse(order?.created_at || item.created_at || "");
    if (!order || !["paid", "pending_fulfillment", "completed", "fulfilled", "shipped", "delivered", "succeeded"].includes(String(order.order_status || "").toLowerCase()) || !Number.isFinite(orderCreated) || orderCreated < salesCutoff || orderCreated > nowMs) continue;
    const sku = String(item.sku || "").trim();
    if (!sku) continue;
    const quantity = Math.max(1, Math.floor(Number(item.quantity) || 1));
    paidCountBySku.set(sku, (paidCountBySku.get(sku) || 0) + quantity);
    const price = Number(item.unit_price);
    if (Number.isFinite(price) && price > 0) {
      if (!paidSalesBySku.has(sku)) paidSalesBySku.set(sku, []);
      for (let index = 0; index < quantity; index += 1) paidSalesBySku.get(sku).push(price);
    }
  }
  const followersBySku = new Map();
  for (const follower of followers || []) {
    if (follower.state && follower.state !== "active") continue;
    const sku = String(follower.sku || "").trim();
    if (sku) followersBySku.set(sku, (followersBySku.get(sku) || 0) + 1);
  }

  const ranked = [];
  for (const product of products || []) {
    const sku = String(product.sku || "").trim();
    const quantity = Math.max(0, Math.floor(Number(product.quantity) || 0));
    if (!sku || !quantity) continue;
    try { assertListable({ ...product, sku }); } catch { continue; }
    const listed = Boolean(product.listed || product.ebay_listing_id || product.shopify_variant_id);
    const daysListed = listed ? ageDays(product.listed_at || product.created_at, nowMs) : 0;
    const saleCount90d = paidCountBySku.get(sku) || 0;
    const followerCount = followersBySku.get(sku) || 0;
    const soldPrices = paidSalesBySku.get(sku) || [];
    const soldPriceMedian = median(soldPrices) ?? (Number(product.sold_price) > 0 ? Number(product.sold_price) : null);
    const startingBid = soldPriceMedian == null ? null : Math.round(soldPriceMedian * 100) / 100;
    const fastSellerScore = Math.min(10, saleCount90d);
    const agedStockScore = daysListed >= 30 ? 3 : 0;
    const followerScore = Math.min(5, followerCount) * 2;
    const score = fastSellerScore * 3 + agedStockScore + followerScore;
    if (score <= 0) continue;
    ranked.push({
      productId: product.id || null,
      sku,
      title: String(product.title || sku),
      quantity,
      imageUrl: product.image_url || null,
      listed,
      daysListed,
      saleCount90d,
      followerCount,
      soldPriceMedian,
      suggestedStartingBid: startingBid,
      score,
      signals: [
        ...(saleCount90d ? [`${saleCount90d} paid unit(s) sold`] : []),
        ...(daysListed >= 30 ? [`listed ${daysListed} days`] : []),
        ...(followerCount ? [`${followerCount} active follower(s)`] : []),
      ],
    });
  }
  return ranked.sort((a, b) => b.score - a.score || b.saleCount90d - a.saleCount90d || b.daysInStock - a.daysInStock || a.title.localeCompare(b.title)).slice(0, Math.min(100, Math.max(1, Number(limit) || 30)));
}

function normalizeShowDate(value) {
  const text = String(value || "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
  const parsed = new Date(`${text}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === text ? text : null;
}

module.exports = { median, ageDays, prepareShowItems, normalizeShowDate };

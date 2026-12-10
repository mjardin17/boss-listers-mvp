// lib/readOnlyFeed.js
// The read-only feed an outside screen (Shelfline in Google AI Studio) shows: every selling site,
// stock and recent orders. Guarded by its own key, READ_FEED_KEY, sent as the X-Read-Key header.
// That key can only read; it cannot list, post, end or change anything. No buyer names, emails or
// addresses are included.
const crypto = require("crypto");

const sha256 = (v) => crypto.createHash("sha256").update(String(v)).digest();

/** @returns {{ ok: true } | { ok: false, status: number, error: string }} */
function checkReadKey(headers, env = process.env) {
  const expected = String(env.READ_FEED_KEY || "").trim();
  if (expected.length < 32) return { ok: false, status: 503, error: "The read-only feed is off: set READ_FEED_KEY (32+ characters) in Boss Listers" };
  const raw = headers && (headers["x-read-key"] ?? headers["X-Read-Key"]);
  const given = Array.isArray(raw) ? raw[0] : raw;
  if (!given) return { ok: false, status: 401, error: "Missing X-Read-Key header" };
  if (!crypto.timingSafeEqual(sha256(given), sha256(expected))) return { ok: false, status: 401, error: "Wrong X-Read-Key" };
  return { ok: true };
}

/** Stock item with only what a screen needs. */
function stockItem(p, stage) {
  return {
    sku: p.sku, title: p.title || "", stage, quantity: Number(p.quantity) || 0,
    price: Number(p.price) > 0 ? Number(p.price) : null, condition: p.condition || "",
    image: /^https:\/\//.test(String(p.image_url || "")) ? p.image_url : null,
    ebayListingId: p.ebay_listing_id || null, updatedAt: p.updated_at || null,
  };
}

/** Order without buyer details. */
function orderRow(o) {
  return {
    id: o.id, site: o.marketplace || "", siteOrderId: o.marketplace_order_id || "", status: o.order_status || "",
    total: Number(o.total_amount ?? o.order_total ?? o.total) || null, currency: o.currency || "USD",
    items: (o.order_items || []).map((i) => ({ sku: i.sku || "", title: i.title || i.item_title || "", quantity: Number(i.quantity) || 0 })),
    createdAt: o.created_at || null,
  };
}

module.exports = { checkReadKey, stockItem, orderRow };

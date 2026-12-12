// lib/readOnlyFeed.js
// The read-only feed an outside screen (Shelfline in Google AI Studio) shows: every selling site,
// stock and recent orders. Guarded by its own key, READ_FEED_KEY, sent as the X-Read-Key header.
// That key can only read; it cannot list, post, end or change anything. No buyer names, emails or
// addresses are included.
const crypto = require("crypto");

const sha256 = (v) => crypto.createHash("sha256").update(String(v)).digest();

/** @returns {{ ok: true } | { ok: false, status: number, error: string }} */
function checkKey(headers, env, envName, header) {
  const expected = String(env[envName] || "").trim();
  if (expected.length < 32) return { ok: false, status: 503, error: `This feed is off: set ${envName} (32+ characters) in Boss Listers` };
  const raw = headers && headers[header.toLowerCase()];
  const given = Array.isArray(raw) ? raw[0] : raw;
  if (!given) return { ok: false, status: 401, error: `Missing ${header} header` };
  if (!crypto.timingSafeEqual(sha256(given), sha256(expected))) return { ok: false, status: 401, error: `Wrong ${header}` };
  return { ok: true };
}
const checkReadKey = (headers, env = process.env) => checkKey(headers, env, "READ_FEED_KEY", "X-Read-Key");
/** The edit key may only rename an item or add a photo (see /api/empire/item-edit). It is separate from the read key. */
const checkEditKey = (headers, env = process.env) => checkKey(headers, env, "EDIT_FEED_KEY", "X-Edit-Key");

/** Only a title change or one photo. Anything else is refused. */
function editRequest(body) {
  const b = body && typeof body === "object" ? body : {};
  if (b.action === "title") {
    if (typeof b.title !== "string") return { ok: false, error: "Send the new title" };
    return { ok: true, request: { action: "update", sku: b.sku, fields: { title: b.title } } };
  }
  if (b.action === "photo") return { ok: true, request: { action: "photo", sku: b.sku, photo: b.photo, replace: b.replace === true } };
  return { ok: false, error: "Only title and photo changes are allowed here" };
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
    soldAt: o.sold_at || null,
    // Shelfline keys off createdAt; for this feed that means platform sale time,
    // never the database receipt/ingestion timestamp.
    createdAt: o.sold_at || null,
  };
}

module.exports = { checkReadKey, checkEditKey, editRequest, stockItem, orderRow };

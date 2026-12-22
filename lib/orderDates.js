// Normalize timestamps that came from a marketplace order payload/API response.
// Never substitute the server's current time or an orders.created_at receipt time.
const DATE_FIELDS = {
  ebay: ["creationDate", "createdDate", "CreatedTime", "created_at", "createdAt"],
  shopify: ["processed_at", "processedAt", "created_at", "createdAt"],
  payhip: ["sale_date", "saleDate", "paid_at", "paidAt", "created_at", "createdAt", "order_date", "orderDate", "date", "timestamp"],
  store: ["sale_date", "saleDate", "sold_at", "soldAt", "paid_at", "paidAt", "created_at", "createdAt", "order_date", "orderDate", "date", "timestamp"],
  whatnot: ["created_at", "createdAt", "created_date", "createdDate"],
};

function asIsoDate(value) {
  if (value == null || value === "") return null;
  let millis;
  if (typeof value === "number" || /^\d{10,13}$/.test(String(value))) {
    const numeric = Number(value);
    millis = numeric < 100_000_000_000 ? numeric * 1000 : numeric;
  } else {
    // Accept real date or datetime strings, not loose values like "today".
    const input = String(value).trim();
    if (!/^\d{4}-\d{2}-\d{2}(?:[Tt ][0-9:.+-]+Z?)?$/.test(input)) return null;
    millis = Date.parse(input);
  }
  if (!Number.isFinite(millis)) return null;
  const date = new Date(millis);
  if (date.getUTCFullYear() < 2000 || date.getTime() > Date.now() + 86_400_000) return null;
  return date.toISOString();
}

/** Read only recognized platform date fields from an order/API/raw payload. */
function platformSoldAt(marketplace, payload) {
  if (!payload || typeof payload !== "object") return null;
  const keys = DATE_FIELDS[String(marketplace || "").toLowerCase()] || DATE_FIELDS.store;
  const roots = [payload, payload.order, payload.data, payload.raw_data, payload.raw_data?.order].filter((v) => v && typeof v === "object");
  for (const root of roots) {
    for (const key of keys) {
      const iso = asIsoDate(root[key]);
      if (iso) return iso;
    }
  }
  return null;
}

module.exports = { asIsoDate, platformSoldAt };

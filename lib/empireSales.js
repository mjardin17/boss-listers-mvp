// lib/empireSales.js
// Recent sales for Empire OS (GET /empire/sales): what sold, for how much, and whether it still has to be shipped.
// Pure logic, reads only. No buyer name, address, email or note ever goes into the answer.
const { mergeFeedOrders } = require("./readOnlyFeed");

const WAITING = new Set(["NOT_STARTED", "IN_PROGRESS"]);
const PAID = new Set(["PAID", "PARTIALLY_REFUNDED"]);

/** paid | unpaid | refunded | canceled, from what eBay says. A cancelled order can still read "not shipped". */
function ebayState(order) {
  if (order.cancelState === "CANCELED") return "canceled";
  if (order.cancelState === "IN_PROGRESS") return "cancel_requested";
  if (order.paymentStatus === "FULLY_REFUNDED") return "refunded";
  return PAID.has(order.paymentStatus) ? "paid" : "unpaid";
}

/**
 * @param {{ebaySold: {available: boolean, note?: string, orders: object[]}, events: object[]|null}} input
 *   events: stored sale events from the other sites, or null when they could not be read
 * @returns {{ok: true, sources: object, sales: object[]}}
 */
function salesReport({ ebaySold, events }) {
  const ebayOrders = ebaySold.available ? ebaySold.orders : [];
  const byId = new Map(ebayOrders.map((o) => [String(o.orderId), o]));
  const sales = mergeFeedOrders([], { ebay: { sold: { orders: ebayOrders } } }, events || []).map((row) => {
    const order = row.site === "ebay" ? byId.get(row.siteOrderId) : null;
    const state = order ? ebayState(order) : "unknown";
    return {
      id: row.id,
      site: row.site,
      soldAt: row.soldAt,
      total: row.total,
      currency: row.currency,
      items: row.items.map(({ sku, title, quantity }) => ({ sku, title, quantity })),
      state,
      // null = this site did not say; never guess that something is shipped.
      needsShipping: order ? state === "paid" && WAITING.has(order.status) : null,
    };
  });
  return {
    ok: true,
    sources: {
      ebay: ebaySold.available ? { ok: true } : { ok: false, note: ebaySold.note || "eBay sales could not be read right now" },
      otherSites: events ? { ok: true } : { ok: false, note: "Sales from the other sites could not be read right now" },
    },
    sales,
  };
}

module.exports = { salesReport, ebayState };

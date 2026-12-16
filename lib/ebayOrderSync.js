/**
 * Order step of the 15-minute inventory sync: every paid eBay order becomes a row in `orders` (with its items), and
 * follows eBay after that (shipped, refunded, canceled). Shipping, profit and the morning message all read that table.
 * It only reads from eBay. The buyer's name and address are kept only while the order waits to ship, because the label
 * needs them, and are wiped once it has shipped or is off. The buyer's username and email are never saved.
 */
const { EbayConnector } = require("./channels/apiConnectors");
const { platformSoldAt } = require("./orderDates");

const LOOKBACK_DAYS = 89;
const END_LAG_MS = 60_000; // eBay refuses a range whose end is "now": its clock may be a little behind ours
const PAGE_SIZE = 100;
const MAX_ORDERS = 1000;
const TIMEOUT_MS = 15_000;
const FINAL = new Set(["shipped", "refunded", "cancelled"]);
const NO_BUYER = {
  buyer_name: null, ship_address_line1: null, ship_address_line2: null, ship_address_city: null,
  ship_address_state: null, ship_address_postal_code: null, ship_address_country: null,
};

const headers = (token) => ({ Authorization: `Bearer ${token}`, Accept: "application/json" });
const amount = (field) => {
  const n = Number(field?.value ?? NaN);
  return Number.isFinite(n) ? n : null;
};

async function fetchRecentEbayOrders({ token, fetchImpl = fetch, days = LOOKBACK_DAYS, limit = MAX_ORDERS }) {
  const now = Date.now();
  const filter = `creationdate:[${new Date(now - days * 86_400_000).toISOString()}..${new Date(now - END_LAG_MS).toISOString()}]`;
  const rows = [];
  for (let offset = 0; offset < limit; offset += PAGE_SIZE) {
    const pageLimit = Math.min(PAGE_SIZE, limit - offset);
    const query = new URLSearchParams({ filter, limit: String(pageLimit), offset: String(offset) });
    const response = await fetchImpl(`${EbayConnector.apiBase()}/sell/fulfillment/v1/order?${query}`, {
      headers: headers(token), signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`eBay order list failed (HTTP ${response.status})`);
    const body = await response.json();
    const page = Array.isArray(body.orders) ? body.orders : [];
    rows.push(...page);
    const total = Number(body.total);
    if (page.length < pageLimit || (body.total != null && Number.isFinite(total) && rows.length >= total)) break;
  }
  return rows;
}

/** Tracking number, carrier and ship date of a shipped order, or null when it was shipped without tracking. */
async function fetchTracking({ token, orderId, fetchImpl = fetch }) {
  const response = await fetchImpl(`${EbayConnector.apiBase()}/sell/fulfillment/v1/order/${encodeURIComponent(orderId)}/shipping_fulfillment`, {
    headers: headers(token), signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`eBay tracking read failed (HTTP ${response.status})`);
  const list = (await response.json()).fulfillments || [];
  const last = list.filter((f) => f.shipmentTrackingNumber).pop() || list[list.length - 1];
  if (!last) return null;
  return { tracking_number: last.shipmentTrackingNumber || null, carrier: last.shippingCarrierCode || null, shipped_at: last.shippedDate || null };
}

/** The saved status for an eBay order, or null while it is not paid. */
function statusOf(order) {
  const cancel = order.cancelStatus?.cancelState;
  if (cancel === "CANCELED") return "cancelled";
  if (order.orderPaymentStatus === "FULLY_REFUNDED") return "refunded";
  if (!["PAID", "PARTIALLY_REFUNDED"].includes(order.orderPaymentStatus)) return null;
  if (order.orderFulfillmentStatus === "FULFILLED") return "shipped";
  return cancel === "IN_PROGRESS" ? "cancel_requested" : "paid";
}

function buyerFields(order) {
  const shipTo = order.fulfillmentStartInstructions?.[0]?.shippingStep?.shipTo || {};
  const address = shipTo.contactAddress || {};
  return {
    buyer_name: shipTo.fullName || null,
    ship_address_line1: address.addressLine1 || null,
    ship_address_line2: address.addressLine2 || null,
    ship_address_city: address.city || null,
    ship_address_state: address.stateOrProvince || null,
    ship_address_postal_code: address.postalCode || null,
    ship_address_country: address.countryCode || null,
  };
}

function ebayCurrency(order) {
  const lines = Array.isArray(order?.lineItems) ? order.lineItems : [];
  const raw = order?.pricingSummary?.total?.currency
    || order?.pricingSummary?.priceSubtotal?.currency
    || order?.pricingSummary?.deliveryCost?.currency
    || lines.map((l) => l?.discountedLineItemCost?.currency || l?.lineItemCost?.currency).find(Boolean)
    || null;
  const text = raw == null ? "" : String(raw).trim().toUpperCase();
  return text || null;
}

/** One eBay order as the rows BossListers saves, or null when it is not a paid sale yet. */
function orderRow(order, skuByListing) {
  const status = statusOf(order);
  const soldAt = platformSoldAt("ebay", order);
  if (!order.orderId || !status || !soldAt) return null;
  const lines = order.lineItems || [];
  const items = lines.map((line) => {
    const quantity = Number(line.quantity) || 1;
    const subtotal = amount(line.discountedLineItemCost) ?? amount(line.lineItemCost);
    const listingId = line.legacyItemId ? String(line.legacyItemId) : null;
    return {
      sku: line.sku || skuByListing.get(listingId) || null, title: line.title || "eBay item", quantity,
      unit_price: subtotal == null ? null : Math.round((subtotal / quantity) * 100) / 100, subtotal, marketplace_item_id: listingId,
    };
  });
  const raw = {
    maxEstimatedDeliveryDate: order.fulfillmentStartInstructions?.[0]?.maxEstimatedDeliveryDate || null,
    shipByDate: lines.map((l) => l.lineItemFulfillmentInstructions?.shipByDate).filter(Boolean).sort()[0] || null,
  };
  return {
    order: {
      marketplace: "ebay", marketplace_order_id: String(order.orderId), sold_at: soldAt, order_status: status,
      total_price: amount(order.pricingSummary?.total), currency: ebayCurrency(order),
      raw_data: raw, ...(status === "paid" ? buyerFields(order) : NO_BUYER),
    },
    items,
  };
}

/** What to save, compared with the rows already there. Pure. */
function planOrders({ ebayOrders = [], existing = [], products = [] }) {
  const skuByListing = new Map(products.filter((p) => p.ebay_listing_id).map((p) => [String(p.ebay_listing_id), p.sku]));
  const saved = new Map(existing.map((row) => [String(row.marketplace_order_id), row]));
  const plan = { add: [], update: [], fillItems: [], fillCurrency: [] };
  for (const raw of ebayOrders) {
    const next = orderRow(raw, skuByListing);
    if (!next) continue;
    const row = saved.get(next.order.marketplace_order_id);
    if (!row) { plan.add.push(next); continue; }
    if (next.items.length && !(row.order_items || []).length) plan.fillItems.push({ id: row.id, ...next });
    if (next.order.currency && !(row.currency && String(row.currency).trim())) {
      plan.fillCurrency.push({ id: row.id, order: next.order });
    }
    const status = next.order.order_status;
    // A label bought here marks the order shipped before eBay does; only a refund or cancel may change it after that.
    if (status !== row.order_status && (FINAL.has(status) || !FINAL.has(row.order_status))) plan.update.push({ id: row.id, row, ...next });
  }
  return plan;
}

const post = (body, prefer) => ({ method: "POST", headers: { Prefer: prefer }, body: JSON.stringify(body) });

/** Saves new orders and follows changes. Never throws: the stock sync must finish whatever happens here. */
async function ordersStep({ tenantId, products, rest, dryRun = false, deps = {} }) {
  const result = { saved: [], updated: [], failed: [] };
  let token, plan;
  try {
    token = await (deps.getToken || (() => new EbayConnector()._getAccessToken(tenantId)))();
    const ebayOrders = await (deps.fetchOrders || fetchRecentEbayOrders)({ token });
    const since = new Date(Date.now() - (LOOKBACK_DAYS + 2) * 86_400_000).toISOString();
    const existing = await rest(`orders?select=id,marketplace_order_id,order_status,currency,tracking_number,order_items(id)&tenant_id=eq.${tenantId}&marketplace=eq.ebay&or=(sold_at.gte.${since},sold_at.is.null)&limit=5000`);
    plan = planOrders({ ebayOrders, existing: existing || [], products });
  } catch (err) {
    result.failed.push({ reason: `eBay orders: ${String(err.message).slice(0, 200)}` });
    return result;
  }
  const tracking = async (order) => {
    if (order.order_status !== "shipped" || dryRun) return {};
    // The order matters more than its tracking number, so a failed read only leaves it blank.
    return (await (deps.fetchTracking || fetchTracking)({ token, orderId: order.marketplace_order_id }).catch(() => null)) || {};
  };
  const saveItems = (orderId, items) => rest("order_items", post(items.map((i) => ({ ...i, order_id: orderId, tenant_id: tenantId })), "return=minimal"));
  const attempt = async (orderId, work) => {
    try { await work(); } catch (err) { result.failed.push({ orderId, reason: `eBay order ${orderId}: ${String(err.message).slice(0, 200)}` }); }
  };

  for (const { order, items } of plan.add) {
    const orderId = order.marketplace_order_id;
    await attempt(orderId, async () => {
      if (!dryRun) {
        const rows = await rest("orders?select=id", post({ ...order, ...(await tracking(order)), tenant_id: tenantId }, "return=representation"));
        result.saved.push({ orderId, status: order.order_status });
        if (items.length) await saveItems(rows[0].id, items);
      } else result.saved.push({ orderId, status: order.order_status });
    });
  }
  for (const { id, order, items } of plan.fillItems) {
    if (!dryRun) await attempt(order.marketplace_order_id, () => saveItems(id, items));
  }
  for (const { id, order } of plan.fillCurrency) {
    if (!dryRun) {
      await attempt(order.marketplace_order_id, () =>
        rest(`orders?id=eq.${id}&tenant_id=eq.${tenantId}`, {
          method: "PATCH",
          headers: { Prefer: "return=minimal" },
          body: JSON.stringify({ currency: order.currency, updated_at: new Date().toISOString() }),
        }),
      );
    }
  }
  for (const { id, row, order } of plan.update) {
    const orderId = order.marketplace_order_id;
    await attempt(orderId, async () => {
      const found = row.tracking_number ? {} : await tracking(order);
      const buyer = Object.fromEntries(Object.keys(NO_BUYER).map((key) => [key, order[key]]));
      const changes = { order_status: order.order_status, ...buyer, ...found, updated_at: new Date().toISOString() };
      if (!dryRun) await rest(`orders?id=eq.${id}&tenant_id=eq.${tenantId}`, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify(changes) });
      result.updated.push({ orderId, from: row.order_status, to: order.order_status });
    });
  }
  return result.saved.length || result.updated.length || result.failed.length ? result : null;
}

module.exports = { fetchRecentEbayOrders, fetchTracking, orderRow, planOrders, ordersStep };

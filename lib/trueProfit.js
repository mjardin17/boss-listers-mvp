"use strict";
// lib/trueProfit.js
// True profit per sold order: what was sold, what the buyer paid for shipping, what it cost
// to buy the item, what eBay charged (final value and other fees), and what shipping labels
// cost (eBay labels from Finances, Shippo labels from label_purchases).
//
// Pure math lives in trueOrderProfit and groupByWeek. loadTrueProfit reads only cached tables
// (orders, order_items, products, ebay_finance_transactions, label_purchases); it never calls
// eBay, so the overview and the costs page stay fast. Fees come from the Morning Run sync.

const { readAll, readFinanceRows, readLabelPurchases, readFinanceState, summarizeFinanceByOrder } = require("./ebayFinances");
const { localDateKey } = require("./readOnlyFeed");
const { platformSoldAt } = require("./orderDates");

const DAY = 86400000;
const LOOKBACK_DAYS = 120;
const round2 = (n) => Math.round(n * 100) / 100;
const num = (v) => (v == null || v === "" ? null : Number.isFinite(Number(v)) ? Number(v) : null);
const cents = (v) => { const amount = num(v); return amount == null ? null : Math.round(amount * 100); };

const orderKey = (marketplace, id) => `${String(marketplace || "").toLowerCase()}|${String(id || "")}`;

function orderCurrency(order) {
  const raw = order?.raw_data && typeof order.raw_data === "object" ? order.raw_data : {};
  const lines = Array.isArray(raw.lineItems) ? raw.lineItems : [];
  const val = order?.currency
    || raw.currency
    || raw.pricingSummary?.total?.currency
    || raw.pricingSummary?.priceSubtotal?.currency
    || raw.order?.pricingSummary?.total?.currency
    || lines.map((l) => l?.discountedLineItemCost?.currency || l?.lineItemCost?.currency).find(Boolean)
    || null;
  const text = val == null ? "" : String(val).trim().toUpperCase();
  return text || null;
}

/**
 * One order's true profit. `finance` is the eBay Finances summary for that order (or null),
 * `shippoCost` the Shippo label total for it, `costBySku` the item cost from the costs page.
 * Missing pieces are listed in `missing` and never guessed; `complete` is true only when none are missing.
 */
function trueOrderProfit({ order, finance = null, shippoCost = null, costBySku = new Map() }) {
  const missing = [];
  const lines = Array.isArray(order.order_items) ? order.order_items : [];
  const isEbay = String(order.marketplace || "").toLowerCase() === "ebay";
  let units = 0;
  let revenue = 0;
  let itemCost = 0;
  let grossKnown = lines.length > 0;
  let itemCostKnown = lines.length > 0;
  let grossCents = 0;
  let itemCostCents = 0;
  const missingCostSkus = new Set();
  for (const line of lines) {
    const rawQty = num(line.quantity);
    const qty = Math.max(0, Number(rawQty ?? 1) || 0);
    units += qty;
    const subtotal = num(line.subtotal);
    const unitPrice = num(line.unit_price);
    const gross = subtotal ?? (unitPrice == null || rawQty == null ? null : unitPrice * qty);
    if (gross == null) { missing.push("sale price"); grossKnown = false; }
    else { revenue += gross; grossCents += cents(gross); }
    const cost = num(line.unit_cost) ?? num(costBySku.get(line.sku));
    if (cost == null || rawQty == null) {
      missing.push("item cost");
      itemCostKnown = false;
      missingCostSkus.add(line.sku ? String(line.sku) : "(SKU not saved)");
    } else { itemCost += cost * qty; itemCostCents += cents(cost) * qty; }
  }
    if (!lines.length) {
    missing.push("order lines");
    missingCostSkus.add("(no saved order lines)");
  }

  const total = num(order.total_price);
  const tax = finance?.tax ?? 0;
  if (total == null) missing.push("order total");
  // Legacy profit views retain their existing buyer-shipping estimate. Empire's money report
  // deliberately uses only recorded label purchases, never this derived amount.
  const buyerShipping = total == null ? 0 : Math.max(0, round2(total - revenue - tax));

  let ebayFees = null;
  let fvf = 0;
  let other = 0;
  let ebayLabel = 0;
  let refunded = false;
  let refundAmount = 0;
  if (isEbay) {
    if (finance?.sold) {
      fvf = finance.finalValueFee;
      other = finance.otherFee;
      ebayFees = round2(fvf + other);
    } else missing.push("eBay fees");
    if (finance) {
      ebayLabel = finance.ebayLabelCost;
      refunded = finance.refunded;
      refundAmount = finance.refundAmount;
    }
  } else {
    missing.push("marketplace fees");
  }
  // Legacy overview behavior; strict reporting below does not use this fallback amount.
  if (!refunded && total != null && String(order.order_status || "").toLowerCase() === "refunded") {
    refunded = true;
    refundAmount = total;
  }
  const labels = round2(ebayLabel + (Number(shippoCost) || 0));
  const net = round2(revenue + buyerShipping - refundAmount - itemCost - fvf - other - labels);
  const status = String(order.order_status || "").toLowerCase();
  const exactSoldAt = order.sold_at || platformSoldAt(order.marketplace, order.raw_data) || null;
  const refundKnown = isEbay ? Boolean(finance?.sold) : !["refunded", "partially_refunded", "partial_refund"].includes(status);
  const refundCents = refundKnown ? cents(isEbay ? finance?.refundAmount || 0 : 0) : null;
  const feesKnown = isEbay && Boolean(finance?.sold && finance.feesKnown);
  const feesCents = feesKnown ? cents((Number(finance.finalValueFee) || 0) + (Number(finance.otherFee) || 0)) : null;
  const shippingKnown = shippoCost != null || Boolean(finance?.hasEbayLabel);
  const shippingCents = shippingKnown ? cents(ebayLabel + (Number(shippoCost) || 0)) : null;
  const rawData = order.raw_data && typeof order.raw_data === "object" ? order.raw_data : {};
  const shippingIncomeCents = cents(rawData.shippingAmount);
  const netKnown = grossKnown && itemCostKnown && refundKnown && feesKnown && shippingKnown && shippingIncomeCents != null;
  const netCents = netKnown ? grossCents + shippingIncomeCents - refundCents - feesCents - shippingCents - itemCostCents : null;
  return {
    key: orderKey(order.marketplace, order.marketplace_order_id || order.id),
    orderId: String(order.marketplace_order_id || order.id || ""),
    site: String(order.marketplace || "").toLowerCase(),
    currency: orderCurrency(order),
    orderStatus: status,
    soldAt: exactSoldAt || order.created_at || null,
    saleDateKnown: Boolean(exactSoldAt),
    createdAt: order.created_at || null,
    shipByDate: typeof order.raw_data?.shipByDate === "string" ? order.raw_data.shipByDate : null,
    shippedAt: order.shipped_at || null,
    trackingSaved: Boolean(order.tracking_number),
    title: lines.length > 1 ? `${lines[0].title || lines[0].sku || "Order"} +${lines.length - 1} more` : lines[0]?.title || lines[0]?.sku || "",
    units,
    revenue: round2(revenue),
    buyerShipping,
    itemCost: round2(itemCost),
    ebayFinalValueFee: round2(fvf),
    ebayOtherFees: round2(other),
    ebayFees,
    labelCost: labels,
    refunded,
    refundAmount: round2(refundAmount),
    net,
    complete: missing.length === 0,
    missing: [...new Set(missing)],
    strict: {
      grossKnown, grossCents: grossKnown ? grossCents : null,
      itemCostKnown, itemCostCents: itemCostKnown ? itemCostCents : null,
      refundKnown, refundCents, feesKnown, feesCents, shippingKnown, shippingCents,
      shippingIncomeCents, netKnown, netCents,
      missingCostSkus: [...missingCostSkus],
    },
  };
}

/** Monday of the week that contains the given local date key (YYYY-MM-DD). */
function weekStartKey(dateKey) {
  const d = new Date(`${dateKey}T00:00:00Z`);
  const offset = (d.getUTCDay() + 6) % 7;
  return new Date(+d - offset * DAY).toISOString().slice(0, 10);
}

/** Sums true-profit rows per local Monday-to-Sunday week, newest first. */
function groupByWeek(rows, timezone = "America/New_York") {
  const weeks = new Map();
  for (const r of rows) {
    if (!r.soldAt || !Number.isFinite(Date.parse(r.soldAt))) continue;
    const start = weekStartKey(localDateKey(new Date(r.soldAt), timezone));
    const w =
      weeks.get(start) ||
      { start, end: new Date(Date.parse(`${start}T00:00:00Z`) + 7 * DAY).toISOString().slice(0, 10), orders: 0, revenue: 0, buyerShipping: 0, itemCost: 0, fees: 0, labelCost: 0, refunds: 0, net: 0, incomplete: 0 };
    w.orders += 1;
    w.revenue = round2(w.revenue + r.revenue);
    w.buyerShipping = round2(w.buyerShipping + r.buyerShipping);
    w.itemCost = round2(w.itemCost + r.itemCost);
    w.fees = round2(w.fees + r.ebayFinalValueFee + r.ebayOtherFees);
    w.labelCost = round2(w.labelCost + r.labelCost);
    w.refunds = round2(w.refunds + r.refundAmount);
    w.net = round2(w.net + r.net);
    if (!r.complete) w.incomplete += 1;
    weeks.set(start, w);
  }
  return [...weeks.values()].sort((a, b) => (a.start < b.start ? 1 : -1));
}

/**
 * Per-order true profit for the owner's tenant, from cached tables only.
 * Returns { rows (newest first), byKey (Map key -> row), financeStatus, financeDetail, lookbackSince }.
 */
async function loadTrueProfit(db, tenantId, { now = Date.now(), limit = Infinity, days = LOOKBACK_DAYS, includeOrders = false } = {}) {
  const safeDays = Number.isInteger(Number(days)) ? Math.min(LOOKBACK_DAYS, Math.max(1, Number(days))) : LOOKBACK_DAYS;
  const since = new Date(now - safeDays * DAY).toISOString();
  const [orders, productsResult, financeResult, labelResult, state] = await Promise.all([
    readAll(() =>
      db
        .from("orders")
        .select("id,marketplace,marketplace_order_id,order_status,currency,sold_at,created_at,total_price,raw_data,shipped_at,tracking_number,updated_at,order_items(sku,title,quantity,unit_price,subtotal,unit_cost)")
        .eq("tenant_id", tenantId)
        .or(`sold_at.gte.${since},and(sold_at.is.null,created_at.gte.${since})`)
        .order("id"),
    ),
    readAll(() => db.from("products").select("sku,cost,category,updated_at").eq("tenant_id", tenantId).order("id")).then((data) => ({ ok: true, data })).catch(() => ({ ok: false, data: [] })),
    readFinanceRows(db, tenantId, since.slice(0, 10)).then((data) => ({ ok: true, data })).catch(() => ({ ok: false, data: [] })),
    readLabelPurchases(db, tenantId, since).then((data) => ({ ok: true, data })).catch(() => ({ ok: false, data: [] })),
    readFinanceState(db, tenantId),
  ]);
  const products = productsResult.data;
  const financeRows = financeResult.data;
  const labels = labelResult.data;
  const costBySku = new Map(products.filter((p) => p.cost != null).map((p) => [p.sku, Number(p.cost)]));
  const categoryBySku = new Map(products.map((p) => [String(p.sku || ""), p.category || null]));
  const finance = summarizeFinanceByOrder(financeRows);
  const shippo = new Map();
  for (const l of labels) {
    if (!l.marketplace_order_id) continue;
    const id = String(l.marketplace_order_id);
    shippo.set(id, round2((shippo.get(id) || 0) + Number(l.amount || 0)));
  }
  const rows = [];
  const records = [];
  let newestOrderReadAt = null;
  let newestCostReadAt = null;
  for (const product of products) if (product.updated_at && (!newestCostReadAt || product.updated_at > newestCostReadAt)) newestCostReadAt = product.updated_at;
  for (const order of orders) {
    if (order.updated_at && (!newestOrderReadAt || order.updated_at > newestOrderReadAt)) newestOrderReadAt = order.updated_at;
    if (String(order.order_status || "").toLowerCase() === "cancelled") continue;
    const id = String(order.marketplace_order_id || "");
    const orderFinance = String(order.marketplace || "").toLowerCase() === "ebay" ? finance.get(id) || null : null;
    const shippoCost = shippo.has(id) ? shippo.get(id) : null;
    const row = trueOrderProfit({ order, finance: orderFinance, shippoCost, costBySku });
    if (String(order.marketplace || "").toLowerCase() === "ebay" && (!financeResult.ok || state?.status !== "ok")) {
      row.strict.refundKnown = false;
      row.strict.refundCents = null;
      row.strict.feesKnown = false;
      row.strict.feesCents = null;
      row.strict.netKnown = false;
      row.strict.netCents = null;
    }
    if (!labelResult.ok) {
      row.strict.shippingKnown = false;
      row.strict.shippingCents = null;
      row.strict.netKnown = false;
      row.strict.netCents = null;
    }
    rows.push(row);
    if (includeOrders) {
      const sourceLines = Array.isArray(order.order_items) ? order.order_items : [];
      const rawData = order.raw_data && typeof order.raw_data === "object" && !Array.isArray(order.raw_data) ? order.raw_data : {};
      records.push({
        id: String(order.marketplace_order_id || order.id || ""),
        site: String(order.marketplace || "").toLowerCase(),
        currency: orderCurrency(order),
        soldAt: row.saleDateKnown ? row.soldAt : null,
        createdAt: order.created_at || null,
        status: String(order.order_status || "").toLowerCase(),
        shipByDate: typeof rawData.shipByDate === "string" ? rawData.shipByDate : null,
        shippedAt: order.shipped_at || null,
        trackingSaved: Boolean(order.tracking_number),
        items: sourceLines.map((line) => ({
          sku: line.sku == null ? null : String(line.sku),
          title: typeof line.title === "string" ? line.title : null,
          quantity: line.quantity == null || line.quantity === "" ? null : Number.isFinite(Number(line.quantity)) ? Number(line.quantity) : null,
          unitPrice: num(line.unit_price),
          subtotal: num(line.subtotal),
          category: categoryBySku.get(String(line.sku || "")) || null,
        })),
      });
    }
  }
  rows.sort((a, b) => (Date.parse(b.soldAt || "") || 0) - (Date.parse(a.soldAt || "") || 0));
  records.sort((a, b) => (Date.parse(b.soldAt || "") || 0) - (Date.parse(a.soldAt || "") || 0));
  const trimmed = rows.slice(0, limit);
  const readAt = new Date(now).toISOString();
  const newestLabelAt = labels.reduce((latest, row) => row.purchased_at && (!latest || row.purchased_at > latest) ? row.purchased_at : latest, null);
  return {
    rows: trimmed,
    byKey: new Map(rows.map((r) => [r.key, r])),
    ...(includeOrders ? { orders: records } : {}),
    financeStatus: state?.status || "never",
    financeDetail: state?.detail || null,
    financeLastReadAt: state?.last_synced_at || null,
    sourceStatus: {
      dataReadAt: readAt,
      orders: { ok: true, lastReadAt: readAt, latestRecordAt: newestOrderReadAt },
      products: productsResult.ok ? { ok: true, lastReadAt: readAt, latestRecordAt: newestCostReadAt } : { ok: false, lastReadAt: readAt, reason: "Saved product costs and categories could not be read." },
      ebayFees: financeResult.ok ? { ok: Boolean(state?.status === "ok"), lastReadAt: readAt, lastSuccessfulSyncAt: state?.last_synced_at || null, reason: state?.status === "ok" ? null : state?.detail || "No successful eBay fee sync is recorded." } : { ok: false, lastReadAt: readAt, reason: "Saved marketplace fee records could not be read." },
      shippingLabels: labelResult.ok ? { ok: true, lastReadAt: readAt, latestPurchaseAt: newestLabelAt, reason: null } : { ok: false, lastReadAt: readAt, reason: "Saved shipping-label costs could not be read." },
    },
    lookbackSince: since,
    dataReadAt: new Date(now).toISOString(),
  };
}

/** One period in plain words. The total is only called profit when no sale is missing a fee or an item cost. */
function periodText(label, { net, sales, incomplete }) {
  const count = `${sales} sale${sales === 1 ? "" : "s"}`;
  const money = `${net < 0 ? "-" : ""}$${Math.abs(Number(net) || 0).toFixed(2)}`;
  if (!incomplete) return `${label}: ${money} true profit on ${count}.`;
  return `${label}: ${money} from ${count} before unknown fees and costs. Not profit yet: ${incomplete} of ${sales} still missing a fee or item cost.`;
}

/** The per-sale profit block the Shelfline feed shows (no internal keys, no buyer data). */
function feedProfit(r) {
  return {
    revenue: r.revenue,
    buyerShipping: r.buyerShipping,
    itemCost: r.itemCost,
    ebayFinalValueFee: r.ebayFinalValueFee,
    ebayOtherFees: r.ebayOtherFees,
    labelCost: r.labelCost,
    refundAmount: r.refundAmount,
    net: r.net,
    complete: r.complete,
    missing: r.missing,
  };
}

/** The fields the weekly profit report needs per order, keyed the same way as loadTrueProfit. */
function trueLinesByKey(byKey) {
  const out = new Map();
  for (const [key, r] of byKey) {
    out.set(key, {
      complete: r.complete,
      buyerShipping: r.buyerShipping,
      fees: round2(r.ebayFinalValueFee + r.ebayOtherFees),
      labelCost: r.labelCost,
      refundAmount: r.refundAmount,
      units: r.units,
    });
  }
  return out;
}

module.exports = {
  LOOKBACK_DAYS,
  feedProfit,
  groupByWeek,
  loadTrueProfit,
  orderKey,
  periodText,
  trueLinesByKey,
  trueOrderProfit,
  weekStartKey,
};

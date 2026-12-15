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

const orderKey = (marketplace, id) => `${String(marketplace || "").toLowerCase()}|${String(id || "")}`;

/**
 * One order's true profit. `finance` is the eBay Finances summary for that order (or null),
 * `shippoCost` the Shippo label total for it, `costBySku` the item cost from the costs page.
 * Missing pieces are listed in `missing` and never guessed; `complete` is true only when none are missing.
 */
function trueOrderProfit({ order, finance = null, shippoCost = 0, costBySku = new Map() }) {
  const missing = [];
  const lines = Array.isArray(order.order_items) ? order.order_items : [];
  const isEbay = String(order.marketplace || "").toLowerCase() === "ebay";
  let units = 0;
  let revenue = 0;
  let itemCost = 0;
  for (const line of lines) {
    const qty = Math.max(0, Number(line.quantity ?? 1) || 0);
    units += qty;
    const gross = num(line.subtotal) ?? (num(line.unit_price) == null ? null : num(line.unit_price) * qty);
    if (gross == null) missing.push("sale price");
    else revenue += gross;
    const cost = num(line.unit_cost) ?? num(costBySku.get(line.sku));
    if (cost == null) missing.push("item cost");
    else itemCost += cost * qty;
  }
  if (!lines.length) missing.push("order lines");

  const total = num(order.total_price);
  const tax = finance?.tax ?? 0;
  if (total == null) missing.push("order total");
  // Buyer-paid shipping is the order total minus item prices and eBay-collected tax.
  // Discounts can make this understate it; it is never negative.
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
  // eBay said the whole sale went back, even when its fee records cannot be read yet.
  if (!refunded && total != null && String(order.order_status || "").toLowerCase() === "refunded") {
    refunded = true;
    refundAmount = total;
  }
  const labels = round2(ebayLabel + (Number(shippoCost) || 0));
  const net = round2(revenue + buyerShipping - refundAmount - itemCost - fvf - other - labels);
  return {
    key: orderKey(order.marketplace, order.marketplace_order_id || order.id),
    orderId: String(order.marketplace_order_id || order.id || ""),
    site: String(order.marketplace || "").toLowerCase(),
    soldAt: order.sold_at || platformSoldAt(order.marketplace, order.raw_data) || order.created_at || null,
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
async function loadTrueProfit(db, tenantId, { now = Date.now(), limit = Infinity } = {}) {
  const since = new Date(now - LOOKBACK_DAYS * DAY).toISOString();
  const [orders, products, financeRows, labels, state] = await Promise.all([
    readAll(() =>
      db
        .from("orders")
        .select("id,marketplace,marketplace_order_id,order_status,currency,sold_at,created_at,total_price,raw_data,order_items(sku,title,quantity,unit_price,subtotal,unit_cost)")
        .eq("tenant_id", tenantId)
        .or(`sold_at.gte.${since},and(sold_at.is.null,created_at.gte.${since})`)
        .order("id"),
    ),
    readAll(() => db.from("products").select("sku,cost").eq("tenant_id", tenantId).order("id")),
    readFinanceRows(db, tenantId, since.slice(0, 10)).catch(() => []),
    readLabelPurchases(db, tenantId, since).catch(() => []),
    readFinanceState(db, tenantId),
  ]);
  const costBySku = new Map(products.filter((p) => p.cost != null).map((p) => [p.sku, Number(p.cost)]));
  const finance = summarizeFinanceByOrder(financeRows);
  const shippo = new Map();
  for (const l of labels) {
    if (!l.marketplace_order_id) continue;
    shippo.set(String(l.marketplace_order_id), round2((shippo.get(String(l.marketplace_order_id)) || 0) + Number(l.amount || 0)));
  }
  const rows = [];
  for (const order of orders) {
    if (String(order.order_status || "").toLowerCase() === "cancelled") continue;
    const id = String(order.marketplace_order_id || "");
    const row = trueOrderProfit({
      order,
      finance: String(order.marketplace || "").toLowerCase() === "ebay" ? finance.get(id) || null : null,
      shippoCost: shippo.get(id) || 0,
      costBySku,
    });
    rows.push(row);
  }
  rows.sort((a, b) => (Date.parse(b.soldAt || "") || 0) - (Date.parse(a.soldAt || "") || 0));
  const trimmed = rows.slice(0, limit);
  return {
    rows: trimmed,
    byKey: new Map(rows.map((r) => [r.key, r])),
    financeStatus: state?.status || "never",
    financeDetail: state?.detail || null,
    lookbackSince: since,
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

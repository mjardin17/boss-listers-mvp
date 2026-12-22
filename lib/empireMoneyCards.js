"use strict";

const { localDateKey } = require("./readOnlyFeed");
const CURRENCY_UNKNOWN = "UNKNOWN";
const roundMoney = (cents) => Math.round(cents) / 100;
const dollarsToCents = (value) => {
  if (value == null || value === "" || !Number.isFinite(Number(value))) return null;
  return Math.round(Number(value) * 100);
};
function parseReportDays(value) {
  if (value == null || value === "") return 30;
  if (typeof value !== "string" || !/^\d+$/.test(value)) return null;
  const days = Number(value);
  return Number.isInteger(days) && days >= 1 && days <= 90 ? days : null;
}
function dateKey(value, timezone) {
  const millis = Date.parse(value || "");
  return Number.isFinite(millis) ? localDateKey(new Date(millis), timezone) : null;
}
function amountMetric(cents, { reason = null, partial = false, omittedOrders = 0 } = {}) {
  return {
    value: cents == null ? null : roundMoney(cents),
    ...(reason ? { reason } : {}),
    ...(partial ? { partial: true, omittedOrders } : {}),
  };
}
function sumMetric(rows, key, label, { allowPartial = false } = {}) {
  if (!rows.length) return amountMetric(0);
  const known = rows.filter((row) => row.strict?.[`${key}Known`] === true && Number.isInteger(row.strict?.[`${key}Cents`]));
  const unknown = rows.length - known.length;
  const sum = known.reduce((total, row) => total + row.strict[`${key}Cents`], 0);
  if (unknown && !allowPartial) return amountMetric(null, { reason: `${label} is missing for ${unknown} order(s); no complete total is available.` });
  if (unknown && allowPartial && !known.length) return amountMetric(null, { reason: `No orders have complete ${label.toLowerCase()} data.` });
  if (unknown) return amountMetric(sum, { reason: `${label} is shown only for ${known.length} complete order(s); ${unknown} order(s) were left out.`, partial: true, omittedOrders: unknown });
  return amountMetric(sum);
}
function netMetric(rows) {
  if (!rows.length) return amountMetric(0);
  const known = rows.filter((row) => row.strict?.netKnown === true && Number.isInteger(row.strict?.netCents));
  const unknown = rows.length - known.length;
  if (!known.length) return amountMetric(null, { reason: `Net profit is unknown for all ${unknown} order(s); required sales, item costs, refunds, fees, recorded shipping costs, and recorded buyer shipping must be known.` });
  const sum = known.reduce((total, row) => total + row.strict.netCents, 0);
  if (unknown) return amountMetric(sum, { reason: `Partial net profit for ${known.length} complete order(s); ${unknown} order(s) were left out because one or more inputs are unknown.`, partial: true, omittedOrders: unknown });
  return amountMetric(sum);
}
function costOmissions(rows) {
  const omitted = rows.filter((row) => row.strict?.itemCostKnown !== true);
  const skus = [...new Set(omitted.flatMap((row) => row.strict?.missingCostSkus || []))].sort();
  const orders = omitted.map((row) => ({ orderId: row.orderId, site: row.site, skus: row.strict?.missingCostSkus || [] }));
  return { count: omitted.length, skus, orders };
}
function metricsMoneyRows(rows) {
  return {
    grossSales: sumMetric(rows, "gross", "Gross sales"),
    refunds: sumMetric(rows, "refund", "Refund amounts"),
    marketplaceFees: sumMetric(rows, "fees", "Marketplace fees"),
    shippingPaid: sumMetric(rows, "shipping", "Saved shipping-label costs"),
    itemCost: sumMetric(rows, "itemCost", "Item costs"),
    netProfit: netMetric(rows),
    orderCount: rows.length,
    costMissing: costOmissions(rows),
  };
}
function groupMoney(rows) {
  const sites = [...new Set(rows.map((row) => row.site || "unknown"))].sort();
  const bySite = {};
  for (const site of sites) bySite[site] = metricsMoneyRows(rows.filter((row) => (row.site || "unknown") === site));
  return { ...metricsMoneyRows(rows), bySite };
}
function bucket(rows) {
  const currencies = [...new Set(rows.map((row) => row.currency || CURRENCY_UNKNOWN))].sort();
  const out = {};
  for (const currency of currencies) {
    const subset = rows.filter((row) => (row.currency || CURRENCY_UNKNOWN) === currency);
    const summary = groupMoney(subset);
    summary.currency = currency;
    if (currency === CURRENCY_UNKNOWN) {
      for (const key of ["grossSales", "refunds", "marketplaceFees", "shippingPaid", "itemCost", "netProfit"]) {
        summary[key] = amountMetric(null, { reason: "Order currency was not recorded; amounts are not combined with another currency." });
      }
    }
    out[currency] = summary;
  }
  return out;
}
function siteSources(rows, sourceStatus = {}) {
  const sites = [...new Set(rows.map((row) => row.site || "unknown"))].sort();
  const bySite = {};
  for (const site of sites) {
    bySite[site] = {
      orders: sourceStatus.orders || { ok: true },
      marketplaceFees: site === "ebay" ? sourceStatus.ebayFees || { ok: false, reason: "Saved eBay fee records were not available." } : { ok: false, reason: `No saved marketplace-fee source is configured for ${site}.` },
      shippingLabels: sourceStatus.shippingLabels || { ok: false, reason: "Saved shipping-label costs could not be read." },
    };
  }
  return { ...sourceStatus, bySite };
}
function markUndatedIncomplete(currencies, count) {
  if (!count) return currencies;
  const reason = `${count} order(s) in this window have no exact sold date and are omitted from dated totals.`;
  for (const summary of Object.values(currencies)) {
    for (const metrics of [summary, ...Object.values(summary.bySite || {})]) {
      for (const key of ["grossSales", "refunds", "marketplaceFees", "shippingPaid", "itemCost", "netProfit"]) {
        const metric = metrics[key];
        if (!metric) continue;
        metric.reason = metric.reason ? `${metric.reason} ${reason}` : reason;
        metric.partial = metric.value != null;
        if (metric.partial) metric.omittedOrders = (metric.omittedOrders || 0) + count;
      }
      if (metrics.costMissing) {
        metrics.costMissing.scope = "dated orders only";
        metrics.costMissing.reason = reason;
      }
    }
  }
  return currencies;
}
function buildMoneyReport({ profit, days = 30, now = new Date(), timezone = "America/New_York" } = {}) {
  const numDays = Number(days);
  if (!Number.isInteger(numDays) || numDays < 1 || numDays > 90) throw new Error("days must be a whole number from 1 to 90");
  const instant = now instanceof Date ? now : new Date(now);
  const today = localDateKey(instant, timezone);
  const startDate = new Date(`${today}T00:00:00.000Z`);
  startDate.setUTCDate(startDate.getUTCDate() - (numDays - 1));
  const from = startDate.toISOString().slice(0, 10);
  const rows = Array.isArray(profit?.rows) ? profit.rows : [];
  const inRange = rows.filter((row) => {
    if (row.saleDateKnown === false) return false;
    const date = dateKey(row.soldAt, timezone);
    return date && date >= from && date <= today;
  });
  const undated = rows.filter((row) => row.saleDateKnown === false && dateKey(row.createdAt, timezone) >= from && dateKey(row.createdAt, timezone) <= today);
  const todayRows = inRange.filter((row) => dateKey(row.soldAt, timezone) === today);
  const undatedToday = undated.filter((row) => dateKey(row.createdAt, timezone) === today);
  const periodCurrencies = markUndatedIncomplete(bucket(inRange), undated.length);
  const todayCurrencies = markUndatedIncomplete(bucket(todayRows), undatedToday.length);
  const readAt = profit?.dataReadAt || instant.toISOString();
  return {
    ok: true,
    period: { from, through: today, days: numDays, orderCount: undated.length ? null : inRange.length, ...(undated.length ? { orderCountReason: `${undated.length} possible order(s) have no exact sold date; order count is incomplete.` } : {}), undatedOrderCount: undated.length, currencies: periodCurrencies },
    today: { date: today, orderCount: undatedToday.length ? null : todayRows.length, ...(undatedToday.length ? { orderCountReason: `${undatedToday.length} possible order(s) have no exact sold date; today's count is incomplete.` } : {}), undatedOrderCount: undatedToday.length, currencies: todayCurrencies },
    dataReadAt: readAt,
    sources: siteSources(inRange, profit?.sourceStatus || {}),
  };
}
function isTradingCardCategory(value) {
  return typeof value === "string" && value.trim().toLowerCase() === "trading cards";
}
function soldStatus(order) {
  if (order.shippedAt || ["shipped", "delivered", "fulfilled"].includes(order.status)) return true;
  if (["paid", "pending", "processing", "partially_refunded", "refunded"].includes(order.status)) return false;
  return null;
}
function lineSalePrice(item) {
  const direct = dollarsToCents(item.subtotal);
  if (direct != null) return roundMoney(direct);
  const unit = dollarsToCents(item.unitPrice);
  const quantity = Number(item.quantity);
  if (unit != null && Number.isInteger(quantity) && quantity > 0) return roundMoney(unit * quantity);
  return null;
}
function buildCardOrdersReport({ orders = [], days = 30, now = new Date(), timezone = "America/New_York", sourceStatus = {} } = {}) {
  const numDays = Number(days);
  if (!Number.isInteger(numDays) || numDays < 1 || numDays > 90) throw new Error("days must be a whole number from 1 to 90");
  const instant = now instanceof Date ? now : new Date(now);
  const today = localDateKey(instant, timezone);
  const start = new Date(`${today}T00:00:00.000Z`);
  start.setUTCDate(start.getUTCDate() - (numDays - 1));
  const from = start.toISOString().slice(0, 10);
  const results = [];
  for (const order of orders) {
    const soldDateKey = dateKey(order.soldAt, timezone);
    const fallbackKey = dateKey(order.createdAt, timezone);
    if (soldDateKey ? soldDateKey < from || soldDateKey > today : !fallbackKey || fallbackKey < from || fallbackKey > today) continue;
    for (const item of Array.isArray(order.items) ? order.items : []) {
      if (!isTradingCardCategory(item.category)) continue;
      const salePrice = lineSalePrice(item);
      const shipped = soldStatus(order);
      results.push({
        orderId: String(order.id || ""),
        site: String(order.site || "unknown"),
        sku: item.sku || null,
        title: item.title || null,
        quantity: item.quantity == null ? null : item.quantity,
        ...(item.quantity == null ? { quantityReason: "The saved order item has no quantity." } : {}),
        salePrice,
        ...(salePrice == null ? { salePriceReason: "The saved order item has no exact line price." } : {}),
        currency: order.currency || null,
        soldDate: order.soldAt || null,
        ...(order.soldAt ? {} : { soldDateReason: "No exact sold date was saved for this order." }),
        shipByDate: order.shipByDate || null,
        shipped,
        ...(shipped == null ? { shippedReason: "No saved fulfillment status or shipped timestamp is available." } : {}),
        trackingSaved: Boolean(order.trackingSaved),
      });
    }
  }
  results.sort((a, b) => (Date.parse(b.soldDate || "") || 0) - (Date.parse(a.soldDate || "") || 0));
  return {
    ok: true,
    from,
    through: today,
    days: numDays,
    cardOrders: results,
    sources: { orders: sourceStatus.orders || { ok: true }, productCategories: sourceStatus.products || { ok: true } },
    dataReadAt: sourceStatus.dataReadAt || instant.toISOString(),
  };
}

module.exports = { buildMoneyReport, buildCardOrdersReport, isTradingCardCategory, amountMetric, dollarsToCents, parseReportDays };

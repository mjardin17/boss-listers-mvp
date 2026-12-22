"use strict";
const { money, paidOrder, totals } = require("../ads/brain");
const { localDateKey } = require("../readOnlyFeed");
const { platformSoldAt } = require("../orderDates");
const { economics, channel } = require("./listingHealth");
const { pages } = require("./listingReview");
const { orderKey, loadTrueProfit, trueLinesByKey } = require("../trueProfit");
const DAY = 86400000;
const soldDate = (o) => o.sold_at || platformSoldAt(o.marketplace, o.raw_data) || o.created_at;
async function recentOrders(db, owner, now = Date.now()) {
  const since = new Date(now - 91 * DAY).toISOString();
  const orders = await pages(() =>
    db
      .from("orders")
      .select(
        "id,marketplace_order_id,marketplace,order_status,currency,sold_at,created_at,tracking_number,carrier,total_price,raw_data,order_items(*)",
      )
      .eq("tenant_id", owner)
      .eq("order_items.tenant_id", owner)
      .or(`sold_at.gte.${since},and(sold_at.is.null,created_at.gte.${since})`)
      .order("id"),
  );
  return orders.map((o) => {
    const { raw_data, ...order } = o;
    return { ...order, sold_at: soldDate(o) };
  });
}
function week(date) {
  const end = new Date(`${date}T00:00:00Z`);
  return end.getUTCDay() === 1
    ? { start: new Date(+end - 7 * DAY).toISOString().slice(0, 10), end: date }
    : null;
}
// trueLines (optional, from lib/trueProfit.js): real eBay fees, label costs, buyer-paid shipping and
// refunds per order. Orders it covers use those values; the rest keep the existing estimate.
function weeklyProfit(date, timezone, orders, products, events, trueLines = new Map()) {
  const period = week(date);
  if (!period) return null;
  function included(value) {
    if (!Number.isFinite(Date.parse(value))) return false;
    const day = localDateKey(new Date(value), timezone);
    return day >= period.start && day < period.end;
  }
  const stock = new Map(products.map((p) => [p.sku, p]));
  const channels = new Map(),
    categories = new Map(),
    items = new Map();
  let profit = 0,
    excluded = 0,
    estimated = 0,
    lines = 0;
  function add(map, name, units, value) {
    const group = map.get(name) || { name, units: 0, profit: 0 };
    group.units += units;
    group.profit = money(group.profit + value);
    map.set(name, group);
  }
  for (const o of orders) {
    if (!paidOrder(o) || !included(soldDate(o))) continue;
    if ((o.currency && o.currency !== "USD") || !o.order_items?.length) {
      excluded++;
      continue;
    }
    const marketplace = channel(o.marketplace) || "Unknown";
    const truth = trueLines.get(orderKey(o.marketplace, o.marketplace_order_id || o.id)) || null;
    for (const line of o.order_items) {
      const p = stock.get(line.sku),
        cost = line.unit_cost ?? p?.cost;
      const units = Number(line.quantity ?? 1),
        gross = line.subtotal ?? (line.unit_price == null ? null : Number(line.unit_price) * units);
      if (!(units > 0) || gross == null || !(Number(gross) >= 0) || cost == null || !(Number(cost) >= 0)) {
        excluded++;
        continue;
      }
      let value;
      if (truth) {
        // Real numbers for this order, shared out by units. Buyer-paid shipping adds, refunds subtract.
        const share = truth.units > 0 ? units / truth.units : 1;
        value = money(
          Number(gross) +
            truth.buyerShipping * share -
            truth.refundAmount * share -
            Number(cost) * units -
            truth.fees * share -
            truth.labelCost * share,
        );
        if (!truth.complete) estimated++;
      } else {
        const estimate = economics({ ...p, sku: line.sku, cost }, { marketplace }, Number(gross) / units);
        const fees = Number(line.seller_fees ?? estimate.fee * units),
          shipping = Number(line.seller_shipping_cost ?? estimate.shipping * units);
        value = money(Number(gross) - Number(cost) * units - fees - shipping);
        if (line.unit_cost == null || line.seller_fees == null || line.seller_shipping_cost == null) estimated++;
      }
      if (!Number.isFinite(value)) {
        excluded++;
        continue;
      }
      add(channels, marketplace, units, value);
      add(categories, p?.category || "Uncategorized", units, value);
      add(items, line.sku || line.title || "Unknown", units, value);
      profit += value;
      lines++;
    }
  }
  const sorted = (map) =>
    [...map.values()].sort((a, b) => b.profit - a.profit || a.name.localeCompare(b.name));
  const ranked = sorted(items);
  // Morning attribution can import Sunday orders on Monday. Use the paid
  // order date for matching sale events, not the ingestion timestamp.
  const orderByEvent = new Map(
    orders
      .filter((o) => o.marketplace_order_id || o.id)
      .map((o) => [`sale:${o.marketplace_order_id || o.id}`, o]),
  );
  const stats = totals(
    events.filter((e) => {
      const sale = orderByEvent.get(e.event_key);
      return sale
        ? paidOrder(sale) && (!sale.currency || sale.currency === "USD") && included(soldDate(sale))
        : included(e.created_at);
    }),
  );
  const ads = {
    spend: stats.spend,
    sales: stats.sales,
    profit: stats.profit,
    roiPct: stats.spend ? money((100 * stats.profit) / stats.spend) : null,
  };
  return {
    ...period,
    timezone,
    lines,
    estimated,
    excluded,
    profit: money(profit),
    afterAds: money(profit - ads.spend),
    byChannel: sorted(channels),
    byCategory: sorted(categories),
    best: ranked[0] || null,
    worst: ranked.at(-1) || null,
    ads,
  };
}
async function weeklyStep(db, owner, date, timezone, orders) {
  const period = week(date);
  if (!period) return { status: "skipped", detail: "Weekly profit runs on Monday." };
  const [products, events, sales, truth] = await Promise.all([
    pages(() =>
      db
        .from("products")
        .select("sku,cost,category,shipping_type,shipping_cost")
        .eq("tenant_id", owner)
        .order("id"),
    ),
    pages(() =>
      db
        .from("ads_events")
        .select("created_at,event_key,spend,sales,margin")
        .eq("tenant_id", owner)
        .gte("created_at", new Date(Date.parse(period.start) - DAY).toISOString())
        .order("event_key"),
    ),
    orders(),
    loadTrueProfit(db, owner, { now: Date.now() }).then((t) => trueLinesByKey(t.byKey)).catch(() => new Map()),
  ]);
  const report = weeklyProfit(date, timezone, sales, products, events, truth);
  return {
    weeklyProfit: report,
    detail: `Week of ${period.start}: $${report.afterAds.toFixed(2)} estimated profit after $${report.ads.spend.toFixed(2)} ads. ${report.lines} lines included, ${report.estimated} estimated; ${report.excluded} orders or lines excluded.`,
  };
}
module.exports = { week, weeklyProfit, recentOrders, weeklyStep };

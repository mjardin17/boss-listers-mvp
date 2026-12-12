"use strict";
const { matchOwnSales } = require("../ownSoldHistory");
const { money, paidOrder } = require("../ads/brain");
const { sameItem } = require("../soldMatch");
const { coversMargin, floorPrice, economics } = require("./listingHealth");
const DAY = 86400000;
const usd = (n) => `$${n.toFixed(2)}`;
const validMargin = (n) =>
  typeof n === "number" && Number.isFinite(n) && n >= 0 && n < 100 && Math.round(n * 100) / 100 === n;
const norm = (s) =>
  String(s || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
const matches = (title, other) =>
  (norm(title) && norm(title) === norm(other)) || sameItem(title, { title: other, status: "sold" });
function median(values) {
  const sorted = values.filter((n) => Number.isFinite(n) && n > 0).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const mid = Math.floor(sorted.length / 2);
  return money((sorted[mid] + sorted[sorted.length - 1 - mid]) / 2);
}
// Index the tenant's paid orders once. Do not add eBay SoldList units to
// order quantities: those feeds can describe the very same transaction.
function signals({ orders = [], ebay = [], sources = [], now = Date.now() }) {
  const bySku = new Map();
  for (const o of orders) {
    const age = now - Date.parse(o.sold_at || o.created_at);
    if (!paidOrder(o) || !(age >= 0 && age < 90 * DAY) || (o.currency && o.currency !== "USD")) continue;
    for (const line of o.order_items || []) {
      const sku = line.sku || line.product_sku;
      const qty = Number(line.quantity ?? 1);
      if (!sku || !(qty > 0)) continue;
      const h = bySku.get(sku) || { units: 0, prices: [], titles: [] };
      h.units += qty;
      h.prices.push(line.subtotal != null ? Number(line.subtotal) / qty : Number(line.unit_price));
      if (line.title) h.titles.push(line.title);
      bySku.set(sku, h);
    }
  }
  return (p) => {
    const h = bySku.get(p.sku) || { units: 0, prices: [], titles: [] };
    const own = matchOwnSales(p.title, ebay).filter((x) => Number(x.price) > 0);
    const matched = sources.filter((s) => matches(p.title, s.title));
    const sold = matched.find((s) => s.soldComps?.count > 0 && Number(s.soldComps.median) > 0)?.soldComps;
    const asks = matched
      .flatMap((s) => s.offers || [])
      .filter(
        (o) =>
          matches(p.title, o.title) && o.price > 0 && o.shippingCost != null && Number(o.shippingCost) >= 0,
      )
      .map((o) => Number(o.price) + Number(o.shippingCost));
    const soldMedian = sold
      ? Number(sold.median)
      : median(own.map((x) => Number(x.price))) || median(h.prices);
    return {
      soldMedian,
      sample: sold ? Number(sold.count) : own.length || h.prices.filter((x) => x > 0).length,
      source: sold ? "sold comps" : own.length ? "eBay sales" : "own sales",
      ask: median(asks),
      units: h.units,
      through: h.units / (h.units + Number(p.quantity)),
      titles: [...own.map((x) => x.title), ...h.titles, ...matched.flatMap((x) => x.soldTitles || [])],
    };
  };
}
function priceProposal(p, l, h, marginPct, now = Date.now(), floor = floorPrice(p, l, marginPct)) {
  const current = economics(p, l);
  if (!validMargin(marginPct) || !current || floor == null || current.price <= 0) return null;
  const days = Math.floor((now - Date.parse(l.posted_at || l.created_at || p.created_at)) / DAY);
  const age = Number.isFinite(days) && days >= 0 ? days : null;
  // Asking prices are weaker evidence than paid sales. Limit their effect,
  // and cap routine moves at 15%; the margin floor always wins.
  const anchor = h.soldMedian ?? current.price;
  const market = h.ask ? anchor * 0.8 + Math.max(anchor * 0.5, Math.min(anchor * 1.5, h.ask)) * 0.2 : anchor;
  const adjustment =
    h.through >= 0.6 ? 0.05 : age >= 60 && h.through < 0.2 ? -0.08 : age >= 30 && h.through < 0.2 ? -0.04 : 0;
  const suggested = money(market * (1 + adjustment));
  const target = money(Math.max(current.price * 0.85, Math.min(current.price * 1.15, suggested)));
  const to = Math.max(floor, target),
    after = economics(p, l, to);
  if (to === current.price || to <= 0 || to > 99999999.99 || !coversMargin(p, after, marginPct)) return null;
  const why =
    floor > target
      ? "The margin floor raises the recommendation."
      : suggested !== target
        ? "The change is limited to 15% today."
        : h.soldMedian || h.ask
          ? "The price follows the matched market evidence."
          : "";
  const reason = `${l.marketplace}: ${usd(current.price)} → ${usd(to)}. ${h.soldMedian ? `${h.sample} ${h.source}, median ${usd(h.soldMedian)}` : "No matched sold prices"}; ${h.ask ? `Sourcing Finder delivered asking median ${usd(h.ask)}` : "no matched delivered asks"}. ${h.units} sold in 90 days, ${Math.round(h.through * 100)}% sell-through; ${age == null ? "age unknown" : `${age} days listed`}. ${adjustment ? `${adjustment > 0 ? "Strong demand" : "Slow stock"}: ${Math.round(adjustment * 100)}%.` : "No demand adjustment."} ${why} Minimum ${usd(floor)} at ${marginPct}% margin. After ${usd(Number(p.cost))} cost, ${usd(after.fee)} fees and ${usd(after.shipping)} shipping: ${usd(after.net)} estimated profit.`;
  return {
    sku: p.sku,
    title: p.title,
    platform: l.marketplace,
    listingId: l.listing_id || null,
    key: l.id || `${l.marketplace}:${l.listing_id || p.id}`,
    updatedAt: p.updated_at,
    version: p.sync_version,
    from: current.price,
    to,
    marginPct,
    floor,
    age,
    sellThrough: h.through,
    unitsSold: h.units,
    soldCount: h.sample,
    soldMedian: h.soldMedian,
    askingMedian: h.ask,
    estimatedProfit: after.net,
    reason,
    manual: l.marketplace !== "store",
  };
}
// Reorder only words already present in the listing. Never import another
// seller's condition, model, grade or promotional claims.
function refreshTitle(p, titles, limit = 80) {
  const words = p.title.trim().split(/\s+/);
  const sold =
    titles.find((t) => matches(p.title, t) && norm(t) !== norm(p.title)) ||
    titles.find((t) => matches(p.title, t));
  const order = sold ? norm(sold).split(" ") : [];
  const index = (word) => {
    const i = order.indexOf(norm(word));
    return i < 0 ? Infinity : i;
  };
  const ranked = sold ? [...words].sort((a, b) => index(a) - index(b)) : words;
  const base = ranked.join(" ");
  const suffix = [p.brand, p.category, p.condition].find(
    (s) => s && !norm(base).includes(norm(s)) && base.length + s.length + 3 <= limit,
  );
  return { title: (suffix ? `${base} - ${suffix}` : base).slice(0, limit).trim(), matched: !!sold };
}
module.exports = { validMargin, signals, priceProposal, refreshTitle };

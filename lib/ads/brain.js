"use strict";
const { feedback } = require("./learning");
const { randomBytes } = require("node:crypto");
const { digitalSkus } = require("../../config/inventory-sync.json");
const { publicPhoto, draftListedSocialContent } = require("../listedSocialDrafts");
const { itemProductUrl } = require("../socialMediaPosters");
const { STORE_URL } = require("../myStore");
const { orderUtm } = require("../saleAttribution");
const money = (n) => Math.round(n * 100) / 100;
const day = () => new Date().toISOString().slice(0, 10);
const code = () => randomBytes(10).toString("hex");
const platforms = ["meta", "google", "pinterest", "tiktok"];
const paidOrder = (o) =>
  !/cancel|refund|void|failed|pending|unpaid|draft|incomplete/i.test(o.order_status || o.status || "");

/** Paid and still to be posted. Some orders ship without a tracking number, so the status counts too. */
const waitsToShip = (o) =>
  paidOrder(o) &&
  !o.tracking_number &&
  !/shipped|fulfilled|delivered/i.test(String(o.fulfillment_status || o.order_status || ""));

function catalog(products, offers = [], feeRate) {
  return [...products.filter((p) => p.status === "active"), ...offers].flatMap((p) => {
    if (!p.sku || !(p.price > 0 && p.quantity > 0)) return [];
    const price = Number(p.price),
      cost = p.cost == null ? null : Number(p.cost);
    const fees =
      p.fees != null ? Number(p.fees) : feeRate >= 0 && feeRate < 1 ? money(price * feeRate) : null;
    const margin =
      cost >= 0 && cost !== null && fees !== null && fees >= 0 ? money(price - cost - fees) : null;
    const kind =
      p.kind ||
      (digitalSkus.includes(p.sku)
        ? "digital"
        : /^book-/i.test(p.sku)
          ? "book"
          : p.published
            ? "outpost"
            : "item");
    const url = p.kind
      ? p.url
      : p.published === true
        ? itemProductUrl(p, STORE_URL)
        : /^\d+$/.test(p.ebay_listing_id)
          ? `https://www.ebay.com/itm/${p.ebay_listing_id}`
          : null;
    return [
      {
        sku: p.sku,
        title: p.title || p.sku,
        category: p.category || kind,
        kind,
        price,
        cost,
        fees,
        margin,
        quantity: Number(p.quantity),
        url: /^https:\/\//.test(url) ? url : null,
        image: publicPhoto(p),
        second: p.image_urls?.find?.((u) => /^https:\/\//.test(u) && u !== publicPhoto(p)) || null,
      },
    ];
  });
}
function totals(rows) {
  const sum = (k) => money(rows.reduce((n, r) => n + Number(r[k] || 0), 0));
  const spend = sum("spend"),
    sales = sum("sales"),
    clicks = sum("clicks"),
    impressions = sum("impressions");
  return {
    spend,
    sales,
    clicks,
    impressions,
    profit: money(sum("margin") - spend),
    costPerSale: sales ? money(spend / sales) : null,
    ctr: impressions ? clicks / impressions : null,
  };
}
// Gamma-Poisson Thompson sampling. One prior sale per target CPA.
// Integer-shape gamma draws are sums of independent exponential draws.
function arm(stats, margin, target, rng = Math.random) {
  let draw = 0;
  for (let i = 0; i <= stats.sales; i++) draw -= Math.log(Math.max(1e-12, rng()));
  return {
    sample: (draw * margin) / (stats.spend + target) - 1,
    expected: ((1 + stats.sales) * margin) / (stats.spend + target) - 1,
  };
}
function rank(items, orders, campaigns, { cap, target, channels = platforms, now = new Date(), rng } = {}) {
  if (!(Number.isFinite(cap) && Number.isFinite(target) && cap >= 1 && target > 0)) return [];
  const { weights } = feedback(campaigns, now);
  const history = new Map();
  for (const o of orders.filter(paidOrder)) {
    const date = new Date(o.sold_at || o.created_at);
    if (!Number.isFinite(+date) || date > now) continue;
    const source = String(orderUtm(o)?.source || "").toLowerCase();
    for (const line of o.order_items || []) {
      const sku = line.sku || line.product_sku;
      const h = history.get(sku) || { sold: 0, season: 0, hours: Array(24).fill(0), sources: {} };
      const q = Math.max(1, Number(line.quantity) || 1);
      h.sold += q;
      h.hours[date.getUTCHours()] += q;
      if (date.getUTCMonth() === now.getUTCMonth()) h.season += q;
      const k = /^(fb|ig|facebook|instagram)$/.test(source) ? "meta" : source;
      if (platforms.includes(k)) h.sources[k] = (h.sources[k] || 0) + q;
      history.set(sku, h);
    }
  }
  const options = [];
  for (const item of items.filter((i) => i.margin > 0 && i.url && i.image)) {
    const h = history.get(item.sku) || { sold: 0, season: 0, hours: [], sources: {} };
    const through = h.sold / (h.sold + item.quantity),
      peak = h.sold ? h.hours.indexOf(Math.max(...h.hours)) : null;
    for (const platform of channels.filter((k) => platforms.includes(k))) {
      const past = campaigns.filter(
        (c) => c.plan.platform === platform && c.plan.item.sku === item.sku && c.plan.budget,
      );
      const stats = totals(past);
      // Use observed contribution (including discounts) when there are sales.
      const contribution = stats.sales
        ? past.reduce((sum, c) => sum + c.profit + c.spend, 0) / stats.sales
        : item.margin;
      const { sample, expected } = arm(stats, contribution, target, rng);
      const from = h.sources[platform] || 0;
      const learned = weights(platform, item.sku);
      // Apply to nonnegative signals, never multiply a negative profit score.
      const score =
        sample +
        learned.channel -
        1 +
        learned.item -
        1 +
        learned.item * Math.log1p(h.sold) +
        through +
        h.season / (h.sold || 1) +
        learned.channel * Math.log1p(from) +
        (peak === now.getUTCHours() ? 0.5 : 0);
      const budget = money(
        Math.min(Math.floor(cap * 100) / 100, Math.max(1, target * (sample > 0 ? 2 : 0.5))),
      );
      const expectedReturn = money(expected * budget);
      const reason = `${h.sold} units sold (${from} from ${platform}), ${Math.round(through * 100)}% sold through, ${h.season} in this month of year, ${peak === null ? "no peak yet" : `peak ${peak}:00 UTC`}. $${item.margin} after cost and fees. ${stats.sales} tracked sales on $${stats.spend}; prior 1 sale per $${target}. Sampled $${money(sample)} profit per dollar; ${sample > 0 ? "boost to two target sales" : "half test"} up to $${cap}. Profit lessons: channel weight ${learned.channel.toFixed(3)}, item weight ${learned.item.toFixed(3)} (1 is neutral).`;
      options.push({ item, platform, score, learned, budget, expectedReturn, target, peak, reason });
    }
  }
  return options.sort((a, b) => b.score - a.score);
}
function link(url, source, medium, campaign, ref) {
  const u = new URL(url);
  for (const [k, v] of Object.entries({
    utm_source: source,
    utm_medium: medium,
    utm_campaign: campaign,
    utm_content: ref,
    ref,
  }))
    u.searchParams.set(k, v);
  return u.href;
}
function creative(choice, angle = "Take a closer look", medium = "paid") {
  const { item, platform } = choice,
    ref = code();
  const campaignLink = link(item.url, platform, medium, ref, ref);
  const ads = [angle, `Find it for $${item.price.toFixed(2)}`].map((hook, i) => {
    const id = code();
    return {
      ref: id,
      headline: `${hook}: ${item.title}`.slice(0, 90),
      caption: `${item.title} · $${item.price.toFixed(2)}. ${hook}.`.slice(0, 100),
      image: (i && item.second) || item.image,
      url: link(item.url, platform, medium, ref, id),
    };
  });
  return { ...choice, ref, url: campaignLink, ads };
}
function organic(p, item = catalog([p])[0]) {
  const ref = code(),
    draft = draftListedSocialContent(p, { campaign: ref });
  const ads = ["facebook", "instagram", "pinterest"].map((platform) => {
    const id = code(),
      url = link(item.url, platform, "social", ref, id);
    const caption = (draft.facebookInstagram[platform] || draft.pinterest.description).replace(
      draft.pinterest.link.replace("utm_source=pinterest", `utm_source=${platform}`),
      url,
    );
    return { platform, ref: id, url, caption, headline: draft.pinterest.title, image: item.image };
  });
  return {
    item,
    platform: "social",
    ref,
    ads,
    url: link(item.url, "social", "social", ref, ref),
    budget: 0,
    reason: `Free daily photo: ${item.quantity} in stock at $${item.price}, published with a listing photo.`,
  };
}
function stopReason(c, events, limit) {
  const s = totals(events),
    target = Math.min(limit, c.plan.target);

  if (s.spend > target * Math.max(1, s.sales))
    return `$${s.spend} spent for ${s.sales} sales exceeds $${target} per sale.`;
  if (s.spend >= c.plan.budget) return `Spent $${s.spend} of $${c.plan.budget} budget.`;
  for (const a of c.plan.ads) {
    const rows = events.filter((e) => e.ref === a.ref),
      mid = Math.floor(rows.length / 2);
    const before = totals(rows.slice(0, mid)),
      after = totals(rows.slice(mid));
    if (before.impressions >= 100 && after.impressions >= 100 && after.ctr < before.ctr * 0.7)
      return `Fatigue on ${a.ref}: CTR fell from ${money(before.ctr * 100)}% to ${money(after.ctr * 100)}% (${before.impressions} then ${after.impressions} views).`;
  }
  return null;
}
module.exports = {
  money,
  day,
  code,
  platforms,
  paidOrder,
  waitsToShip,
  catalog,
  totals,
  arm,
  rank,
  link,
  creative,
  organic,
  stopReason,
};

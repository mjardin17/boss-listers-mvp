"use strict";
const { computeFees } = require("../feeCalculator");
const { paidOrder, money } = require("../ads/brain");
const { publicPhoto } = require("../listedSocialDrafts");
const { digitalSkus } = require("../../config/inventory-sync.json");
const DAY = 86400000;
const clean = (value) =>
  String(value || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
const channel = (value) =>
  ({
    fb: "facebook",
    "facebook marketplace": "facebook",
    tiktok: "tiktok-shop",
    tiktok_shop: "tiktok-shop",
    "tiktok shop": "tiktok-shop",
    outpost: "store",
  })[clean(value)] || clean(value);
const usd = (value) => `$${value.toFixed(2)}`;
const known = (n) => n !== null && n !== "" && Number.isFinite(Number(n)) && Number(n) >= 0;

// shipping_cost on a product is a quote charged to the buyer, not necessarily
// the seller's postage. Prefer a channel's net expense when recorded.
function economics(p, l, price = l.listed_price ?? p.price) {
  if (!known(p.cost) || !known(price)) return null;
  price = Number(price);
  const marketplace = channel(l.marketplace);
  const fees = computeFees({ marketplace, salePrice: price, weightLb: Number(p.weight_lb) || undefined });
  const explicit = known(l.seller_shipping_cost);
  const shipping = explicit
    ? Number(l.seller_shipping_cost)
    : digitalSkus.includes(p.sku)
      ? 0
      : Math.max(0, fees.shippingCost - (p.shipping_type === "flat" ? Number(p.shipping_cost) || 0 : 0));
  const rate = Number(process.env.ADS_FEE_RATE);
  const fee = marketplace === "store" && rate >= 0 && rate < 1 ? money(price * rate) : fees.referralFee;
  return {
    price,
    fee,
    shipping,
    estimatedShipping: !explicit,
    net: money(price - fee - shipping - Number(p.cost)),
  };
}
// Round fractional-cent acquisition costs and the required profit up, so
// rounding a displayed net profit cannot make an unsafe price look viable.
function coversMargin(p, quote, marginPct) {
  if (!quote || !Number.isFinite(marginPct)) return false;
  const cents = Math.round(quote.price * 100);
  const expense =
    Math.ceil(Number(p.cost) * 100 - 1e-7) +
    Math.round(quote.fee * 100) +
    Math.ceil(quote.shipping * 100 - 1e-7);
  return cents - expense >= Math.ceil((cents * Math.round(marginPct * 100)) / 10000);
}
function floorPrice(p, l, marginPct = 0) {
  if (!economics(p, l) || !Number.isFinite(marginPct) || marginPct < 0 || marginPct >= 100) return null;
  const enough = (cents) => coversMargin(p, economics(p, l, cents / 100), marginPct);
  let cents = 0,
    high = 100;
  while (!enough(high)) {
    if (high >= 9999999999) return null;
    high = Math.min(9999999999, high * 2);
  }
  while (cents < high) {
    const mid = Math.floor((high + cents) / 2);
    if (enough(mid)) high = mid;
    else cents = mid + 1;
  }
  return cents / 100;
}
function inventory(products, listings, posts = []) {
  const grouped = new Map();
  for (const p of products) {
    if (
      !p.sku ||
      !["active", "ended", "expired"].includes(p.status) ||
      !(Number(p.quantity) > Number(p.reserved_quantity || 0))
    )
      continue;
    grouped.set(p.id, { p, live: [], ended: new Map(), blocked: new Set() });
  }
  function add(row, l) {
    const platform = channel(l.marketplace);
    if (!row || !platform) return;
    if (["ended", "expired"].includes(l.status)) {
      const prior = row.ended.get(platform);
      if (!l.sold_at && (!prior || String(l.updated_at) > String(prior.updated_at)))
        row.ended.set(platform, { ...l, marketplace: platform });
      return;
    }
    if (["sold", "closed"].includes(l.status)) return;
    row.blocked.add(platform);
    if (!["active", "posted"].includes(l.status) || l.listed_quantity === 0) return;
    if (
      l.listing_id &&
      row.live.some((x) => x.marketplace === platform && String(x.listing_id) === String(l.listing_id))
    )
      return;
    row.live.push({
      ...l,
      marketplace: platform,
      listed_price:
        l.listed_price ??
        l.draft?.price ??
        (platform === "ebay" && row.p.ebay_listing_id === l.listing_id ? row.p.last_ebay_price : undefined),
    });
  }
  const ended = new Set();
  for (const l of listings) {
    if (["ended", "expired", "sold"].includes(l.status) && l.listing_id)
      ended.add(`${l.product_id}:${channel(l.marketplace)}:${l.listing_id}`);
    add(grouped.get(l.product_id), l);
  }
  for (const l of posts) {
    const row = grouped.get(l.product_id);
    if (
      l.state === "closed" ||
      (l.listing_id && ended.has(`${l.product_id}:${channel(l.marketplace)}:${l.listing_id}`))
    )
      continue;
    if (row && l.state === "published" && !l.listing_id && row.blocked.has(channel(l.marketplace))) continue;
    add(row, { ...l, status: l.state === "published" ? "posted" : l.state });
  }
  for (const row of grouped.values()) {
    const { p } = row;
    if (p.ebay_listing_id && !ended.has(`${p.id}:ebay:${p.ebay_listing_id}`))
      add(row, {
        marketplace: "ebay",
        listing_id: p.ebay_listing_id,
        listed_price: p.last_ebay_price ?? p.price,
        status: p.status,
        created_at: p.listed_at || p.created_at,
      });
    if (p.status === "active" && p.published && !row.blocked.has("store"))
      add(row, { marketplace: "store", status: "active", created_at: p.created_at });
  }
  return grouped;
}
function leakScan(rows, now = Date.now()) {
  const approvals = [],
    identities = new Map(),
    unsafe = new Set(),
    floors = new Map(),
    holdPrices = new Set();
  let checked = 0,
    missingViews = 0,
    missingCost = 0;
  function propose(p, type, summary, fields = {}) {
    holdPrices.add(p.sku);
    if (type !== "stale_listing") unsafe.add(p.sku);
    approvals.push({
      type,
      sku: p.sku,
      title: `${p.title || p.sku} · ${p.sku}`,
      summary,
      href: `/stock?sku=${encodeURIComponent(p.sku)}`,
      ...fields,
    });
  }
  for (const { p, live } of rows.values()) {
    if (!live.length) continue;
    const channels = [...new Set(live.map((l) => l.marketplace))];
    for (const name of channels) {
      const copies = live.filter((l) => l.marketplace === name);
      if (copies.length > 1)
        propose(
          p,
          "duplicate_listing",
          `${copies.length} active ${name} listings for one SKU (${copies.map((l) => l.listing_id || l.id).join(", ")}). Check accounts and stock, keep the correct listing and close only confirmed duplicates.`,
        );
    }
    // Normal cross-posts of one canonical product are intentional. Flag distinct
    // inventory records sharing a barcode or an identical title and photo.
    const barcode = String(p.upc || p.gtin || "").trim();
    const identity = /^\d{8,14}$/.test(barcode)
      ? `upc:${barcode}`
      : p.title && publicPhoto(p)
        ? `${clean(p.title)}|${publicPhoto(p)}`
        : null;
    if (identity) {
      const group = identities.get(identity) || [];
      group.push({ p, channels });
      identities.set(identity, group);
    }
    for (const l of live) {
      checked++;
      const label = [l.marketplace, l.listing_id].filter(Boolean).join(" ");
      const reviewLink =
        l.marketplace === "ebay" && /^\d{6,20}$/.test(l.listing_id)
          ? { href: `https://www.ebay.com/itm/${l.listing_id}` }
          : {};
      const margin = economics(p, l);
      if (!margin) missingCost++;
      else {
        const floor = floorPrice(p, l);
        if (floor == null) {
          holdPrices.add(p.sku);
          continue;
        }
        floors.set(p.sku, Math.max(floors.get(p.sku) || 0, floor));
        if (margin.net < 0) {
          const summary = `${label}: ${usd(margin.price)} less ${usd(Number(p.cost))} cost, ${usd(margin.fee)} estimated fees and ${usd(margin.shipping)} ${margin.estimatedShipping ? "estimated " : ""}net shipping loses ${usd(-margin.net)} per sale. Verify postage and raise the price to at least ${usd(floor)} to break even.`;
          // Only the Outpost reads the saved price directly. Never represent
          // a local edit as a live marketplace revision.
          const action =
            l.marketplace === "store" && Number(p.price) < floor
              ? {
                  type: "set_price",
                  source: "profit_leak",
                  sku: p.sku,
                  from: Number(p.price),
                  to: floor,
                  summary,
                }
              : undefined;
          propose(p, "below_cost", summary, action ? { action } : reviewLink);
        }
      }
      const end = Date.parse(l.views_as_of),
        started = Date.parse(l.posted_at || l.created_at);
      if (!(known(l.views_30d) && end <= now && end >= now - 2 * DAY && started <= end - 30 * DAY)) {
        missingViews++;
        continue;
      }
      if (Number(l.views_30d) === 0)
        propose(
          p,
          "stale_listing",
          `${label} had zero views over 30 days ending ${l.views_as_of.slice(0, 10)}. Replace the lead photo and put the brand and model first in the title. Revise the existing listing rather than posting another.`,
          reviewLink,
        );
    }
  }
  for (const group of identities.values()) {
    if (group.length < 2 || new Set(group.flatMap((x) => x.channels)).size < 2) continue;
    group.forEach((x) => {
      unsafe.add(x.p.sku);
      holdPrices.add(x.p.sku);
    });
    propose(
      group[0].p,
      "duplicate_listing",
      `Possible duplicate across channels: ${group.map((x) => `${x.p.sku} on ${x.channels.join("/")}`).join("; ")}. Verify whether these are separate units. If not, link the listings to one stock record and retire the extra SKU.`,
    );
  }
  return {
    approvals,
    unsafe,
    holdPrices,
    floors,
    detail: `Checked ${checked} active listings. ${approvals.length} fixes for review. ${missingCost} missing cost or price; ${missingViews} without a verified 30-day view window.`,
  };
}

const fits = {
  poshmark: /\b(apparel|handbags?|shoes|footwear)\b/i,
  mercari: /\b(electronics|toys?|games?)\b/i,
  depop: /\b(streetwear|denim|y2k)\b/i,
  amazon: /\b(isbn|textbooks?)\b/i,
  whatnot: /\b(cards?|collectibles?|comics?|diecast|coins?|trading cards?|hot wheels)\b/i,
  etsy: /\b(handmade|craft supplies|vintage)\b/i,
  facebook: /\b(furniture|local pickup|patio|appliances?|home decor)\b/i,
  ebay: /\b(cards?|collectibles?|electronics|diecast|toys?|coins?|comics?|vintage)\b/i,
  "tiktok-shop": /\b(beauty|cosmetics|fashion accessories)\b/i,
};
function crossGaps(rows, orders, unsafe, now = Date.now()) {
  const demand = new Map(),
    categories = new Map([...rows.values()].map(({ p }) => [p.sku, clean(p.category)]));
  for (const order of orders) {
    const age = now - Date.parse(order.sold_at || order.created_at);
    if (!paidOrder(order) || !(age >= 0 && age <= 90 * DAY)) continue;
    for (const line of order.order_items || []) {
      const category = clean(line.category) || categories.get(line.sku || line.product_sku);
      if (!category) continue;
      const key = `${channel(order.marketplace)}:${category}`;
      demand.set(key, (demand.get(key) || 0) + (Number(line.quantity) || 1));
    }
  }
  const gaps = [];
  for (const { p, live, blocked, ended } of rows.values()) {
    if (
      !live.length ||
      unsafe.has(p.sku) ||
      !p.title ||
      !publicPhoto(p) ||
      !(p.price > 0) ||
      digitalSkus.includes(p.sku)
    )
      continue;
    for (const [platform, pattern] of Object.entries(fits)) {
      if (p.status !== "active" || blocked.has(platform) || ended.has(platform)) continue;
      const sales = demand.get(`${platform}:${clean(p.category)}`) || 0;
      const match = pattern.exec(`${p.category || ""} ${p.title}`);
      if (!sales && !match) continue;
      const margin = economics(p, { marketplace: platform });
      if (margin && margin.net <= 0) continue;
      const why = sales
        ? `${sales} units in ${p.category} sold on ${platform} in 90 days`
        : `“${match[0]}” fits ${platform}`;
      gaps.push({
        product: p,
        platform,
        sales,
        reason: `Listed on ${[...new Set(live.map((l) => l.marketplace))].join(", ")}, not ${platform}. ${why}. ${margin ? `Estimated profit ${usd(margin.net)}.` : "Cost missing; verify profit first."}`,
      });
    }
  }
  return gaps.sort((a, b) => b.sales - a.sales);
}
module.exports = { coversMargin, floorPrice, inventory, economics, leakScan, crossGaps, channel };

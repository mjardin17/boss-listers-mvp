"use strict";
// lib/weeklyMission.js
// Step 1 of JOB-WEEKLY-MISSION: deterministic, explainable weekly mission maker.
// Reads real 7-day and 28-day sales per item type and site, stock levels and ages,
// video results (views, clicks, tracked sales), and Shelfline account numbers when
// configured. Applies plain rules (zero paid AI, zero invented numbers) and outputs
// ONE mission with <= 3 concrete tasks, each with its justifying real number and
// sample size. Under 10 data points for a rule -> says "not enough data yet" and
// falls back to a safe default mission (list more of what sold, post what got the
// most views). Never uses Base Set 2 Charizard 4/130 (lib/listingGuards.js).

const { isListable } = require("./listingGuards");
const { stockStage } = require("./stockList");
const { paidOrder, money } = require("./ads/brain");
const {
  DEFAULT_TIMEZONE,
  normalizeItemType,
  extractDayAndHour,
  formatHour12,
  buildVideoScoreboard,
} = require("./videoScoreboard");
const { analyzeVideoScoreboard } = require("./videoLearnLoop");
const { hasKnownViews } = require("./videoStatsJoin");
const { getMondayWeekStart, buildWeekDays } = require("./weeklyVideoCalendar");

const DAY_MS = 86400000;
const SHORT_WINDOW_DAYS = 7;
const LONG_WINDOW_DAYS = 28;
const MIN_RULE_DATA_POINTS = 10;
const MAX_TASKS = 3;
const NOT_ENOUGH_DATA_TEXT = "not enough data yet";

const ITEM_TYPE_MATCHERS = [
  { type: "Trading cards", re: /\b(pokemon|pokémon|trading card|tcg|sportscard|sports card|baseball card|basketball card|football card|yugioh|yu-gi-oh|magic the gathering|mtg|psa|bgs|cgc|charizard|pikachu)\b/i },
  { type: "Diecast", re: /\b(hot wheels|hotwheels|diecast|die-cast|matchbox|majorette|greenlight|m2 machines|johnny lightning|auto world|car culture|treasure hunt)\b/i },
  { type: "Figures", re: /\b(action figure|transformers|funko|marvel legends|star wars black|g\.i\. joe|neca|sh figuarts|figurine|collectible figure)\b/i },
  { type: "Comics", re: /\b(comic|comics|graphic novel|back issue|marvel comics|dc comics)\b/i },
  { type: "Apparel", re: /\b(shirt|t-shirt|jacket|hoodie|jeans|denim|pants|sneakers|hat|cap|jersey)\b/i },
  { type: "Collectibles", re: /\b(ornament|vintage|collectible|plush|lego|toy|memorabilia|bobblehead|pin|poster)\b/i },
];

const VIDEO_SERIES_BY_TYPE = {
  Diecast: "Pick Your Car",
  "Trading cards": "Card Showcase",
  Figures: "Figure Spotlight",
  Comics: "Comic Flip",
  Apparel: "Closet Drop",
  Collectibles: "Shelf Pick",
};

const SITE_LABELS = {
  ebay: "eBay",
  etsy: "Etsy",
  shopify: "Shopify",
  whatnot: "Whatnot",
  amazon: "Amazon",
  woocommerce: "WooCommerce",
  mercari: "Mercari",
  poshmark: "Poshmark",
  depop: "Depop",
  facebook: "Facebook",
  bonanza: "Bonanza",
  tiktokshop: "TikTok Shop",
  tiktok_shop: "TikTok Shop",
};

function siteLabel(site) {
  const key = String(site || "").trim().toLowerCase();
  if (!key) return "your store";
  return SITE_LABELS[key] || key.charAt(0).toUpperCase() + key.slice(1);
}

function inferItemType(item, fallbackNiche = null) {
  const explicit = item?.itemType || item?.category || item?.lane || null;
  if (explicit) {
    const normalized = normalizeItemType(explicit, fallbackNiche);
    if (normalized && normalized !== "Other") return normalized;
  }
  const text = [item?.title, item?.name, item?.product_title, item?.sku, item?.description]
    .filter(Boolean)
    .join(" ");
  for (const matcher of ITEM_TYPE_MATCHERS) {
    if (matcher.re.test(text)) return matcher.type;
  }
  return normalizeItemType(explicit, fallbackNiche);
}

function itemTypePlural(itemType) {
  const clean = String(itemType || "items").trim();
  if (!clean || clean === "Other") return "items";
  if (clean === "Diecast") return "die-cast cars";
  if (clean === "Trading cards") return "trading cards";
  return clean.toLowerCase();
}

function defaultChannelForType(itemType, channels = []) {
  const list = Array.isArray(channels) ? channels : [];
  const lower = String(itemType || "").toLowerCase();
  if (lower.includes("diecast") || lower.includes("car")) {
    const found = list.find((c) => /diecast|car/i.test(`${c.name || ""} ${c.niche || ""} ${c.group || ""}`));
    return found?.name || "Diecast";
  }
  if (lower.includes("card")) {
    const found = list.find((c) => /card/i.test(`${c.name || ""} ${c.niche || ""} ${c.group || ""}`));
    return found?.name || "Cards";
  }
  return list[0]?.name || "Main";
}

function orderTimestampMs(order) {
  return Date.parse(order?.sold_at || order?.soldAt || order?.created_at || order?.createdAt || "");
}

function isCountableSaleOrder(order) {
  if (!order || typeof order !== "object") return false;
  if (order.state && ["canceled", "refunded", "unpaid"].includes(String(order.state).toLowerCase())) return false;
  return paidOrder(order);
}

function extractSaleLines(order, productBySku) {
  const rawItems = Array.isArray(order?.order_items)
    ? order.order_items
    : Array.isArray(order?.items)
      ? order.items
      : [];
  if (!rawItems.length) {
    const fallback = {
      sku: order?.sku || null,
      title: order?.title || "Sale",
      quantity: 1,
      unitPrice: Number(order?.total_price ?? order?.total ?? order?.price ?? 0) || 0,
    };
    if (!isListable(fallback)) return [];
    const prod = fallback.sku ? productBySku.get(String(fallback.sku).toLowerCase()) : null;
    return [{
      ...fallback,
      itemType: inferItemType(prod || fallback),
      revenue: money(fallback.unitPrice),
    }];
  }
  const out = [];
  for (const line of rawItems) {
    const sku = line?.sku || line?.product_sku || null;
    const prod = sku ? productBySku.get(String(sku).toLowerCase()) : null;
    const candidate = {
      sku,
      title: line?.title || line?.product_title || prod?.title || order?.title || "Sale",
      category: line?.category || prod?.category || null,
      lane: line?.lane || prod?.lane || null,
      description: prod?.description || "",
    };
    if (!isListable(candidate)) continue;
    const qtyRaw = Number(line?.quantity ?? 1);
    const quantity = Number.isFinite(qtyRaw) && qtyRaw > 0 ? Math.round(qtyRaw) : 1;
    const sub = Number(line?.subtotal);
    const unit = Number(line?.unit_price ?? line?.price);
    const rev = Number.isFinite(sub) && sub >= 0
      ? money(sub)
      : Number.isFinite(unit) && unit >= 0
        ? money(unit * quantity)
        : 0;
    out.push({
      sku,
      title: candidate.title,
      quantity,
      itemType: inferItemType(candidate),
      revenue: rev,
    });
  }
  return out;
}

function summarizeSalesWindow(orders, productBySku, nowMs, days) {
  const cutoff = nowMs - days * DAY_MS;
  const byItemType = new Map();
  const bySite = new Map();
  let orderCount = 0;
  let itemCount = 0;
  let revenue = 0;

  for (const order of Array.isArray(orders) ? orders : []) {
    if (!isCountableSaleOrder(order)) continue;
    const ts = orderTimestampMs(order);
    if (!Number.isFinite(ts) || ts < cutoff || ts > nowMs + DAY_MS) continue;
    const lines = extractSaleLines(order, productBySku);
    if (!lines.length) continue;

    const site = String(order.marketplace || order.site || "unknown").trim().toLowerCase() || "unknown";
    orderCount += 1;

    let orderRev = 0;
    let orderUnits = 0;
    for (const line of lines) {
      orderUnits += line.quantity;
      orderRev = money(orderRev + line.revenue);

      const typeCur = byItemType.get(line.itemType) || {
        itemType: line.itemType,
        salesCount: 0,
        orderCount: 0,
        revenue: 0,
        bySite: {},
      };
      typeCur.salesCount += line.quantity;
      typeCur.orderCount += 1;
      typeCur.revenue = money(typeCur.revenue + line.revenue);
      typeCur.bySite[site] = (typeCur.bySite[site] || 0) + line.quantity;
      byItemType.set(line.itemType, typeCur);
    }

    if (orderRev === 0) {
      const topTotal = Number(order.total_price ?? order.total ?? order.price);
      if (Number.isFinite(topTotal) && topTotal > 0) orderRev = money(topTotal);
    }

    itemCount += orderUnits;
    revenue = money(revenue + orderRev);

    const siteCur = bySite.get(site) || { site, label: siteLabel(site), orderCount: 0, itemCount: 0, revenue: 0 };
    siteCur.orderCount += 1;
    siteCur.itemCount += orderUnits;
    siteCur.revenue = money(siteCur.revenue + orderRev);
    bySite.set(site, siteCur);
  }

  const itemTypes = [...byItemType.values()]
    .map((entry) => {
      const topSiteEntry = Object.entries(entry.bySite).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0] || null;
      return {
        ...entry,
        topSite: topSiteEntry ? topSiteEntry[0] : null,
        topSiteLabel: topSiteEntry ? siteLabel(topSiteEntry[0]) : null,
        topSiteSales: topSiteEntry ? topSiteEntry[1] : 0,
      };
    })
    .sort((a, b) => b.salesCount - a.salesCount || b.revenue - a.revenue || a.itemType.localeCompare(b.itemType));

  const sites = [...bySite.values()].sort(
    (a, b) => b.itemCount - a.itemCount || b.revenue - a.revenue || a.site.localeCompare(b.site)
  );

  return {
    days,
    orderCount,
    itemCount,
    revenue,
    byItemType: itemTypes,
    bySite: sites,
  };
}

function summarizeStock(products, nowMs) {
  const safe = (Array.isArray(products) ? products : []).filter((p) => p && isListable(p));
  const byType = new Map();
  let totalItems = 0;
  let listedItems = 0;
  let listedUnits = 0;
  let unlistedItems = 0;
  let staleListedItems = 0;

  for (const p of safe) {
    const stage = stockStage(p);
    if (stage === "archived" || stage === "sold") continue;
    const itemType = inferItemType(p);
    const qty = Math.max(0, Number(p.quantity ?? 1) || 0);
    const ts = Date.parse(p.listed_at || p.created_at || p.updated_at || "");
    const ageDays = Number.isFinite(ts) ? Math.max(0, Math.round((nowMs - ts) / DAY_MS)) : null;

    const cur = byType.get(itemType) || {
      itemType,
      totalItems: 0,
      listedItems: 0,
      listedUnits: 0,
      unlistedItems: 0,
      staleListedItems: 0,
      ageSum: 0,
      ageCount: 0,
      oldestAgeDays: null,
    };

    totalItems += 1;
    cur.totalItems += 1;
    if (stage === "listed") {
      listedItems += 1;
      listedUnits += qty;
      cur.listedItems += 1;
      cur.listedUnits += qty;
      if (ageDays != null) {
        cur.ageSum += ageDays;
        cur.ageCount += 1;
        cur.oldestAgeDays = cur.oldestAgeDays == null ? ageDays : Math.max(cur.oldestAgeDays, ageDays);
        if (ageDays >= LONG_WINDOW_DAYS) {
          staleListedItems += 1;
          cur.staleListedItems += 1;
        }
      }
    } else {
      unlistedItems += 1;
      cur.unlistedItems += 1;
    }
    byType.set(itemType, cur);
  }

  const byItemType = [...byType.values()]
    .map((entry) => ({
      itemType: entry.itemType,
      totalItems: entry.totalItems,
      listedItems: entry.listedItems,
      listedUnits: entry.listedUnits,
      unlistedItems: entry.unlistedItems,
      staleListedItems: entry.staleListedItems,
      avgAgeDays: entry.ageCount > 0 ? Math.round(entry.ageSum / entry.ageCount) : null,
      oldestAgeDays: entry.oldestAgeDays,
    }))
    .sort((a, b) => b.totalItems - a.totalItems || a.itemType.localeCompare(b.itemType));

  return {
    totalItems,
    listedItems,
    listedUnits,
    unlistedItems,
    staleListedItems,
    byItemType,
  };
}

function summarizeVideoWindow(videos, nowMs, days) {
  const cutoff = nowMs - days * DAY_MS;
  const rows = (Array.isArray(videos) ? videos : []).filter((v) => {
    const ts = Date.parse(v.postedAt || "");
    if (!Number.isFinite(ts)) return false;
    return ts >= cutoff && ts <= nowMs + DAY_MS;
  });

  let views = 0;
  let viewsKnownCount = 0;
  let clicks = 0;
  let clicksKnownCount = 0;
  let trackedSales = 0;
  let inferredSales = 0;
  let totalSales = 0;
  let revenue = 0;

  for (const v of rows) {
    if (hasKnownViews(v.views)) {
      views += Number(v.views);
      viewsKnownCount += 1;
    }
    if (typeof v.clicks === "number" && Number.isFinite(v.clicks)) {
      clicks += v.clicks;
      clicksKnownCount += 1;
    }
    trackedSales += Number(v.trackedSalesCount || 0);
    inferredSales += Number(v.inferredSalesCount || 0);
    totalSales += Number(v.salesCount || 0);
    revenue = money(revenue + Number(v.revenue || 0));
  }

  return {
    days,
    videoCount: rows.length,
    views: viewsKnownCount > 0 ? views : null,
    viewsKnownCount,
    clicks: clicksKnownCount > 0 ? clicks : null,
    clicksKnownCount,
    trackedSales,
    inferredSales,
    totalSales,
    revenue,
  };
}

function summarizeShelfline({ shelflineConfigured = false, shelflineChannels = [], shelflineStats = [] } = {}) {
  const channels = Array.isArray(shelflineChannels) ? shelflineChannels : [];
  const stats = Array.isArray(shelflineStats) ? shelflineStats : [];
  const configured = Boolean(shelflineConfigured || channels.length > 0 || stats.length > 0);
  if (!configured) {
    return {
      configured: false,
      connectedChannels: 0,
      totalChannels: 0,
      uploadsLeftTotal: null,
      countedPosts: 0,
      totalViews: null,
      totalLikes: null,
      totalComments: null,
      channels: [],
      note: "Shelfline is not configured yet.",
    };
  }

  const connected = channels.filter((c) => c && (c.connected === true || c.status === "connected"));
  const uploadsKnown = channels.filter((c) => c && Number.isFinite(Number(c.uploadsLeft)));
  const uploadsLeftTotal = uploadsKnown.length
    ? uploadsKnown.reduce((sum, c) => sum + Number(c.uploadsLeft), 0)
    : null;

  const viewsRows = stats.filter((s) => s && hasKnownViews(s.views));
  const likesRows = stats.filter((s) => s && Number.isFinite(Number(s.likes)));
  const commentsRows = stats.filter((s) => s && Number.isFinite(Number(s.comments)));

  return {
    configured: true,
    connectedChannels: connected.length,
    totalChannels: channels.length,
    uploadsLeftTotal,
    countedPosts: stats.length,
    totalViews: viewsRows.length ? viewsRows.reduce((sum, s) => sum + Number(s.views), 0) : null,
    totalLikes: likesRows.length ? likesRows.reduce((sum, s) => sum + Number(s.likes), 0) : null,
    totalComments: commentsRows.length ? commentsRows.reduce((sum, s) => sum + Number(s.comments), 0) : null,
    channels: channels.map((c) => ({
      id: c.id || null,
      name: c.name || "Channel",
      niche: c.niche || null,
      connected: Boolean(c.connected === true || c.status === "connected"),
      uploadsLeft: Number.isFinite(Number(c.uploadsLeft)) ? Number(c.uploadsLeft) : null,
    })),
    note: null,
  };
}

function nextDateForDayIndex(weekStart, dayIndex, hour = 18) {
  const days = buildWeekDays(weekStart);
  const match = days.find((d) => d.dayIndex === dayIndex) || days[4] || days[0];
  const hh = String(Math.max(0, Math.min(23, Number(hour) || 18))).padStart(2, "0");
  return {
    dayIndex: match.dayIndex,
    dayName: match.dayName,
    hour: Math.max(0, Math.min(23, Number(hour) || 18)),
    hourLabel: formatHour12(hour),
    scheduledDate: match.date,
    scheduledIso: `${match.date}T${hh}:00:00`,
  };
}

function pickBestVideoSlot(videos, timeZone) {
  const bySlot = new Map();
  let sampleSize = 0;

  for (const v of videos) {
    const slot = extractDayAndHour(v.postedAt, timeZone);
    if (!slot) continue;
    const hasSignal =
      (hasKnownViews(v.views) && Number(v.views) > 0) ||
      (typeof v.clicks === "number" && v.clicks > 0) ||
      Number(v.salesCount || 0) > 0;
    if (!hasSignal) continue;
    sampleSize += 1;

    const key = `${v.channel}|${slot.dayIndex}|${slot.hour}`;
    const cur = bySlot.get(key) || {
      channel: v.channel || "Main",
      dayIndex: slot.dayIndex,
      dayName: slot.dayName,
      hour: slot.hour,
      videoCount: 0,
      views: 0,
      clicks: 0,
      trackedSales: 0,
      salesCount: 0,
      revenue: 0,
    };
    cur.videoCount += 1;
    cur.views += hasKnownViews(v.views) ? Number(v.views) : 0;
    cur.clicks += typeof v.clicks === "number" ? v.clicks : 0;
    cur.trackedSales += Number(v.trackedSalesCount || 0);
    cur.salesCount += Number(v.salesCount || 0);
    cur.revenue = money(cur.revenue + Number(v.revenue || 0));
    bySlot.set(key, cur);
  }

  const ranked = [...bySlot.values()].sort((a, b) => {
    const scoreA = a.trackedSales * 500 + a.salesCount * 250 + a.clicks * 10 + a.views;
    const scoreB = b.trackedSales * 500 + b.salesCount * 250 + b.clicks * 10 + b.views;
    return scoreB / Math.max(1, b.videoCount) - scoreA / Math.max(1, a.videoCount) || scoreB - scoreA;
  });

  return { best: ranked[0] || null, sampleSize };
}

function pickBestVideoType(videos) {
  const byType = new Map();
  let sampleSize = 0;

  for (const v of videos) {
    const hasSignal =
      (hasKnownViews(v.views) && Number(v.views) > 0) ||
      (typeof v.clicks === "number" && v.clicks > 0) ||
      Number(v.salesCount || 0) > 0;
    if (!hasSignal) continue;
    sampleSize += 1;

    const primaryType = (Array.isArray(v.itemTypes) && v.itemTypes[0]) || "Other";
    const format = v.format === "walkthrough" ? "walkthrough" : "short";
    const cur = byType.get(primaryType) || {
      itemType: primaryType,
      channel: v.channel || "Main",
      format,
      videoCount: 0,
      views: 0,
      clicks: 0,
      trackedSales: 0,
      salesCount: 0,
      revenue: 0,
    };
    cur.videoCount += 1;
    cur.views += hasKnownViews(v.views) ? Number(v.views) : 0;
    cur.clicks += typeof v.clicks === "number" ? v.clicks : 0;
    cur.trackedSales += Number(v.trackedSalesCount || 0);
    cur.salesCount += Number(v.salesCount || 0);
    cur.revenue = money(cur.revenue + Number(v.revenue || 0));
    byType.set(primaryType, cur);
  }

  const ranked = [...byType.values()].sort((a, b) => {
    const scoreA = a.trackedSales * 500 + a.salesCount * 250 + a.clicks * 10 + a.views;
    const scoreB = b.trackedSales * 500 + b.salesCount * 250 + b.clicks * 10 + b.views;
    return scoreB - scoreA || b.videoCount - a.videoCount;
  });

  return { best: ranked[0] || null, sampleSize };
}

/**
 * Pure weekly mission builder.
 * Real data only: never invents sales, stock, views, or clicks.
 * Rules with < 10 data points say "not enough data yet" and use a safe default.
 */
function buildWeeklyMission({
  sales = [],
  products = [],
  videoDrafts = [],
  videoLinks = [],
  shelflineStats = [],
  shelflineChannels = [],
  shelflineConfigured = false,
  channels = [],
  now = new Date(),
  timeZone = DEFAULT_TIMEZONE,
  minDataPoints = MIN_RULE_DATA_POINTS,
} = {}) {
  const nowDate = now instanceof Date ? now : new Date(now);
  const nowMs = nowDate.getTime();
  const weekStart = getMondayWeekStart(nowDate);

  // Guard every product and video draft against blocked items (Base Set 2 Charizard 4/130)
  const safeProducts = (Array.isArray(products) ? products : []).filter((p) => p && isListable(p));
  const productBySku = new Map();
  for (const p of safeProducts) {
    if (p.sku) productBySku.set(String(p.sku).toLowerCase(), p);
  }

  const safeDrafts = (Array.isArray(videoDrafts) ? videoDrafts : [])
    .filter((d) => d && isListable(d))
    .map((d) => ({
      ...d,
      items: (Array.isArray(d.items) ? d.items : []).filter((it) => it && isListable(it)),
    }));

  const safeOrders = (Array.isArray(sales) ? sales : []).filter((o) => {
    if (!o) return false;
    const items = Array.isArray(o.order_items) ? o.order_items : Array.isArray(o.items) ? o.items : [];
    if (!items.length) return isListable(o);
    return items.some((it) => isListable(it));
  });

  // 1. Sales metrics (7d and 28d)
  const sales7d = summarizeSalesWindow(safeOrders, productBySku, nowMs, SHORT_WINDOW_DAYS);
  const sales28d = summarizeSalesWindow(safeOrders, productBySku, nowMs, LONG_WINDOW_DAYS);

  // 2. Stock levels and ages
  const stock = summarizeStock(safeProducts, nowMs);
  const stockByType = new Map(stock.byItemType.map((entry) => [entry.itemType, entry]));

  // 3. Video results via existing scoreboard + learn loop (28d orders & drafts)
  const cutoff28 = nowMs - LONG_WINDOW_DAYS * DAY_MS;
  const orders28d = safeOrders.filter((o) => {
    const ts = orderTimestampMs(o);
    return Number.isFinite(ts) && ts >= cutoff28;
  });
  const scoreboard = buildVideoScoreboard({
    drafts: safeDrafts,
    orders: orders28d,
    links: Array.isArray(videoLinks) ? videoLinks : [],
    stats: Array.isArray(shelflineStats) ? shelflineStats : [],
    now: nowDate,
    timeZone,
  });
  const learnLoop = analyzeVideoScoreboard(scoreboard, { timeZone });
  const video7d = summarizeVideoWindow(scoreboard.videos, nowMs, SHORT_WINDOW_DAYS);
  const video28d = summarizeVideoWindow(scoreboard.videos, nowMs, LONG_WINDOW_DAYS);

  // 4. Shelfline account numbers (only when configured)
  const shelfline = summarizeShelfline({ shelflineConfigured, shelflineChannels, shelflineStats });
  const effectiveChannels = shelfline.channels.length ? shelfline.channels : Array.isArray(channels) ? channels : [];

  const videos28dRows = scoreboard.videos.filter((v) => {
    const ts = Date.parse(v.postedAt || "");
    return Number.isFinite(ts) && ts >= cutoff28;
  });

  const tasks = [];

  // -------------------------------------------------------------------------
  // RULE 1: What to list (sales per item type & site + stock levels & ages)
  // -------------------------------------------------------------------------
  const salesSampleSize = sales28d.itemCount;
  const topType28 = sales28d.byItemType[0] || null;
  const topType7 = topType28 ? sales7d.byItemType.find((t) => t.itemType === topType28.itemType) : sales7d.byItemType[0] || null;

  if (salesSampleSize >= minDataPoints && topType28) {
    const typeStock = stockByType.get(topType28.itemType) || { listedUnits: 0, listedItems: 0, unlistedItems: 0, avgAgeDays: null };
    const sales7Count = topType7 ? topType7.salesCount : 0;
    const weeklyPace = Math.max(sales7Count, Math.ceil(topType28.salesCount / 4));
    const desiredBuffer = Math.max(3, Math.min(15, Math.ceil(weeklyPace * 1.5)));
    const targetCount = typeStock.listedUnits < desiredBuffer
      ? Math.max(3, Math.min(15, desiredBuffer - typeStock.listedUnits + Math.ceil(weeklyPace / 2)))
      : Math.max(3, Math.min(10, weeklyPace));
    const siteName = topType28.topSiteLabel || "your top selling site";
    const agePart = typeStock.avgAgeDays != null ? `, avg stock age ${typeStock.avgAgeDays}d` : "";

    tasks.push({
      id: `task-list-${weekStart}`,
      kind: "list_stock",
      title: `List ${targetCount} more ${itemTypePlural(topType28.itemType)}${topType28.topSite ? ` on ${siteName}` : ""}`,
      targetCount,
      itemType: topType28.itemType,
      site: topType28.topSite || null,
      channel: null,
      format: null,
      schedule: null,
      justification: `${topType28.salesCount} ${topType28.itemType} sold in the last 28 days (${sales7Count} in 7 days, $${topType28.revenue.toFixed(2)}), with ${typeStock.listedUnits} listed in stock${agePart}. Top site: ${siteName} (${topType28.topSiteSales}).`,
      realNumber: {
        label: "28-day sales",
        value: topType28.salesCount,
        revenue: topType28.revenue,
        sales7d: sales7Count,
        listedUnits: typeStock.listedUnits,
      },
      sampleSize: salesSampleSize,
      enoughData: true,
      fallback: false,
    });
  } else {
    const soldType = topType28?.itemType || stock.byItemType[0]?.itemType || null;
    const targetCount = 3;
    const fallbackTitle = topType28
      ? `List ${targetCount} more ${itemTypePlural(topType28.itemType)}`
      : soldType
        ? `List ${targetCount} more ${itemTypePlural(soldType)}`
        : `List ${targetCount} more of what sold`;
    const realPart = topType28
      ? `${topType28.salesCount} real sale${topType28.salesCount === 1 ? "" : "s"} in 28 days`
      : `${salesSampleSize} real sales in 28 days`;

    tasks.push({
      id: `task-list-${weekStart}`,
      kind: "list_stock",
      title: fallbackTitle,
      targetCount,
      itemType: soldType,
      site: topType28?.topSite || null,
      channel: null,
      format: null,
      schedule: null,
      justification: `${NOT_ENOUGH_DATA_TEXT} (${realPart}; need at least ${minDataPoints} sales). Safe default: list more of what sold.`,
      realNumber: {
        label: "28-day sales",
        value: salesSampleSize,
      },
      sampleSize: salesSampleSize,
      enoughData: false,
      fallback: true,
    });
  }

  // -------------------------------------------------------------------------
  // RULE 2: Which videos to make (views, clicks, tracked sales over 28d)
  // -------------------------------------------------------------------------
  const videoTypeRank = pickBestVideoType(videos28dRows);
  const videoSampleSize = videoTypeRank.sampleSize;

  if (videoSampleSize >= minDataPoints && videoTypeRank.best) {
    const win = videoTypeRank.best;
    const seriesName = VIDEO_SERIES_BY_TYPE[win.itemType] || `${win.itemType} Spotlight`;
    const targetCount = 3;
    const channelName = win.channel || defaultChannelForType(win.itemType, effectiveChannels);
    const statParts = [];
    if (win.views > 0) statParts.push(`${win.views.toLocaleString()} views`);
    if (win.clicks > 0) statParts.push(`${win.clicks} clicks`);
    if (win.trackedSales > 0) statParts.push(`${win.trackedSales} tracked sales`);
    else if (win.salesCount > 0) statParts.push(`${win.salesCount} video sales`);

    tasks.push({
      id: `task-videos-${weekStart}`,
      kind: "make_videos",
      title: `Make ${targetCount} ${seriesName} videos`,
      targetCount,
      itemType: win.itemType,
      site: null,
      channel: channelName,
      format: win.format || "short",
      schedule: nextDateForDayIndex(weekStart, 3, 18), // Wed 6 PM default slot for batch
      justification: `${win.itemType} videos led the last 28 days with ${statParts.join(", ")} across ${win.videoCount} video${win.videoCount === 1 ? "" : "s"}.`,
      realNumber: {
        label: win.trackedSales > 0 ? "Tracked video sales" : win.views > 0 ? "28-day views" : "Video clicks",
        value: win.trackedSales > 0 ? win.trackedSales : win.views > 0 ? win.views : win.clicks,
        views: win.views,
        clicks: win.clicks,
        trackedSales: win.trackedSales,
      },
      sampleSize: videoSampleSize,
      enoughData: true,
      fallback: false,
    });
  } else {
    const bestViews = scoreboard.highlights.bestVideoByViews;
    const hasTopViews = bestViews && !bestViews.notEnoughData && Number(bestViews.views) > 0;
    const fallbackType = topType28?.itemType || stock.byItemType[0]?.itemType || null;
    const fallbackChannel = hasTopViews
      ? bestViews.channel
      : defaultChannelForType(fallbackType, effectiveChannels);
    const seriesName = VIDEO_SERIES_BY_TYPE[fallbackType] || "short";

    tasks.push({
      id: `task-videos-${weekStart}`,
      kind: "make_videos",
      title: hasTopViews
        ? `Make 2 videos like "${bestViews.title}"`
        : fallbackType
          ? `Make 2 ${seriesName} videos`
          : "Make 2 videos of what got the most views",
      targetCount: 2,
      itemType: fallbackType,
      site: null,
      channel: fallbackChannel,
      format: "short",
      schedule: nextDateForDayIndex(weekStart, 3, 18),
      justification: hasTopViews
        ? `${NOT_ENOUGH_DATA_TEXT} (${videoSampleSize} video data points; need ${minDataPoints}). Safe default: make more like your top-viewed video (${bestViews.views.toLocaleString()} views).`
        : `${NOT_ENOUGH_DATA_TEXT} (${videoSampleSize} video data points; need ${minDataPoints}). Safe default: post what got the most views.`,
      realNumber: {
        label: hasTopViews ? "Top video views" : "Video data points",
        value: hasTopViews ? bestViews.views : videoSampleSize,
      },
      sampleSize: videoSampleSize,
      enoughData: false,
      fallback: true,
    });
  }

  // -------------------------------------------------------------------------
  // RULE 3: Best posting day/time and channel (Shelfline + video timing)
  // -------------------------------------------------------------------------
  const slotRank = pickBestVideoSlot(videos28dRows, timeZone);
  const slotSampleSize = slotRank.sampleSize;

  if (slotSampleSize >= minDataPoints && slotRank.best) {
    const winSlot = slotRank.best;
    const schedule = nextDateForDayIndex(weekStart, winSlot.dayIndex, winSlot.hour);
    const hourText = schedule.hourLabel;
    const statParts = [];
    if (winSlot.views > 0) statParts.push(`${winSlot.views.toLocaleString()} views`);
    if (winSlot.clicks > 0) statParts.push(`${winSlot.clicks} clicks`);
    if (winSlot.trackedSales > 0) statParts.push(`${winSlot.trackedSales} tracked sales`);
    else if (winSlot.salesCount > 0) statParts.push(`${winSlot.salesCount} sales`);

    const shelfNote = shelfline.configured
      ? ` Shelfline shows ${shelfline.connectedChannels} connected channel${shelfline.connectedChannels === 1 ? "" : "s"}${shelfline.uploadsLeftTotal != null ? ` (${shelfline.uploadsLeftTotal} uploads left)` : ""}.`
      : "";

    tasks.push({
      id: `task-post-${weekStart}`,
      kind: "schedule_video_slot",
      title: `Post ${schedule.dayName} ${hourText} to the ${winSlot.channel} channel`,
      targetCount: 1,
      itemType: videoTypeRank.best?.itemType || topType28?.itemType || null,
      site: null,
      channel: winSlot.channel,
      format: "short",
      schedule,
      justification: `${schedule.dayName} ${hourText} on ${winSlot.channel} delivered ${statParts.join(", ")} across ${winSlot.videoCount} video${winSlot.videoCount === 1 ? "" : "s"}.${shelfNote}`,
      realNumber: {
        label: winSlot.trackedSales > 0 ? "Slot tracked sales" : "Slot views",
        value: winSlot.trackedSales > 0 ? winSlot.trackedSales : winSlot.views,
        views: winSlot.views,
        trackedSales: winSlot.trackedSales,
      },
      sampleSize: slotSampleSize,
      enoughData: true,
      fallback: false,
    });
  } else {
    const bestViews = scoreboard.highlights.bestVideoByViews;
    const hasTopViews = bestViews && !bestViews.notEnoughData && Number(bestViews.views) > 0;
    const channelName = hasTopViews
      ? bestViews.channel
      : defaultChannelForType(topType28?.itemType || stock.byItemType[0]?.itemType, effectiveChannels);
    const schedule = nextDateForDayIndex(weekStart, 5, 18); // Friday 6 PM safe default slot

    tasks.push({
      id: `task-post-${weekStart}`,
      kind: "schedule_video_slot",
      title: `Post ${schedule.dayName} ${schedule.hourLabel} to the ${channelName} channel`,
      targetCount: 1,
      itemType: topType28?.itemType || stock.byItemType[0]?.itemType || null,
      site: null,
      channel: channelName,
      format: "short",
      schedule,
      justification: hasTopViews
        ? `${NOT_ENOUGH_DATA_TEXT} (${slotSampleSize} timed video posts; need ${minDataPoints}). Safe default: post what got the most views (${bestViews.views.toLocaleString()} views on ${bestViews.channel}).`
        : `${NOT_ENOUGH_DATA_TEXT} (${slotSampleSize} timed video posts; need ${minDataPoints}). Safe default: post what got the most views.`,
      realNumber: {
        label: hasTopViews ? "Top video views" : "Timed video posts",
        value: hasTopViews ? bestViews.views : slotSampleSize,
      },
      sampleSize: slotSampleSize,
      enoughData: false,
      fallback: true,
    });
  }

  const finalTasks = tasks.slice(0, MAX_TASKS);
  const allFallback = finalTasks.every((t) => t.fallback);
  const anyFallback = finalTasks.some((t) => t.fallback);

  let title;
  if (allFallback) {
    title = "Safe default week: list more of what sold and post what got views";
  } else if (finalTasks[0]?.enoughData && finalTasks[0]?.itemType) {
    const leadSite = finalTasks[0].site ? ` on ${siteLabel(finalTasks[0].site)}` : "";
    const leadChannel = finalTasks[2]?.channel || finalTasks[1]?.channel;
    title = leadChannel
      ? `Push ${itemTypePlural(finalTasks[0].itemType)}${leadSite} and ${leadChannel} videos`
      : `Push ${itemTypePlural(finalTasks[0].itemType)}${leadSite}`;
  } else if (finalTasks[1]?.enoughData && finalTasks[1]?.channel) {
    title = `Double down on ${finalTasks[1].channel} videos this week`;
  } else {
    title = "This week's BossListers mission";
  }

  const summary = allFallback
    ? `Not enough data yet (under ${minDataPoints} data points per rule) — using the safe default mission: list more of what sold and post what got the most views.`
    : anyFallback
      ? `Built from your real 7-day and 28-day numbers. Rules under ${minDataPoints} data points say "${NOT_ENOUGH_DATA_TEXT}" and use safe defaults.`
      : `Built from your real 7-day and 28-day sales (${sales28d.itemCount}), stock (${stock.listedUnits} listed units), and video results (${video28d.videoCount} videos).`;

  return {
    id: `mission-${weekStart}`,
    weekStart,
    generatedAt: nowDate.toISOString(),
    timeZone,
    title,
    summary,
    minDataPoints,
    fallbackUsed: anyFallback,
    allFallback,
    draftOnly: true,
    tasks: finalTasks,
    metrics: {
      sales7d,
      sales28d,
      stock,
      video7d,
      video28d,
      shelfline,
      learnLoopEnoughData: learnLoop.enoughData,
    },
  };
}

/**
 * Live data loader for BossListers: reads real orders (28 days), stock, video drafts,
 * tracked video links, local channels, and Shelfline stats/channels when configured.
 * Never invents numbers; records source status honestly if any store is offline.
 */
async function loadWeeklyMissionInputs({ tenantId, env = process.env, fetchImpl = fetch, now = new Date() } = {}) {
  const { listStock } = require("./supabaseInventory");
  const { listDrafts } = require("./videoDraft");
  const { listVideoLinks } = require("./videoTracking");
  const channelVideos = require("./channelVideos");
  const shelfline = require("./shelflineClient");

  const sources = {
    orders: { ok: false, count: 0, note: null },
    stock: { ok: false, count: 0, note: null },
    videoDrafts: { ok: false, count: 0, note: null },
    videoLinks: { ok: false, count: 0, note: null },
    shelfline: { ok: false, configured: false, note: null },
  };

  const nowDate = now instanceof Date ? now : new Date(now);
  const since28Iso = new Date(nowDate.getTime() - LONG_WINDOW_DAYS * DAY_MS).toISOString();

  async function readOrders() {
    if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
      sources.orders.note = "Order database is not configured.";
      return [];
    }
    try {
      const { createClient } = require("@supabase/supabase-js");
      const db = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
      const { data, error } = await db
        .from("orders")
        .select(
          "id,marketplace,marketplace_order_id,order_status,total_price,sold_at,created_at,utm_source,utm_medium,utm_campaign,ads_ref,raw_data,order_items(sku,title,quantity,unit_price,subtotal)"
        )
        .eq("tenant_id", tenantId)
        .or(`sold_at.gte.${since28Iso},and(sold_at.is.null,created_at.gte.${since28Iso})`)
        .order("sold_at", { ascending: false, nullsFirst: false })
        .order("created_at", { ascending: false })
        .limit(500);
      if (error) {
        sources.orders.note = "Orders could not be read right now.";
        return [];
      }
      const rows = Array.isArray(data) ? data : [];
      sources.orders = { ok: true, count: rows.length, note: null };
      return rows;
    } catch {
      sources.orders.note = "Orders could not be read right now.";
      return [];
    }
  }

  async function readStock() {
    if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
      sources.stock.note = "Stock database is not configured.";
      return [];
    }
    try {
      const rows = await listStock(tenantId);
      const list = Array.isArray(rows) ? rows : [];
      sources.stock = { ok: true, count: list.length, note: null };
      return list;
    } catch {
      sources.stock.note = "Stock could not be read right now.";
      return [];
    }
  }

  async function readVideoDrafts() {
    try {
      const rows = await listDrafts(tenantId, 200);
      const list = Array.isArray(rows) ? rows : [];
      sources.videoDrafts = { ok: true, count: list.length, note: null };
      return list;
    } catch {
      sources.videoDrafts.note = "Video drafts could not be read.";
      return [];
    }
  }

  async function readVideoLinks() {
    try {
      const rows = await listVideoLinks({ tenantId });
      const list = Array.isArray(rows) ? rows : [];
      sources.videoLinks = { ok: true, count: list.length, note: null };
      return list;
    } catch {
      sources.videoLinks.note = "Video links could not be read.";
      return [];
    }
  }

  async function readShelfline() {
    try {
      await shelfline.loadStoredSettingsIntoEnv(env);
      if (!shelfline.isConfigured(env)) {
        sources.shelfline = { ok: false, configured: false, note: "Shelfline is not configured." };
        return { configured: false, stats: [], channels: [] };
      }
      const [statsRes, channelsRes] = await Promise.all([
        shelfline.getStats(fetchImpl, env),
        shelfline.listChannels(fetchImpl, env),
      ]);
      const ok = Boolean(statsRes.ok || channelsRes.ok);
      sources.shelfline = {
        ok,
        configured: true,
        note: ok ? null : statsRes.reason || channelsRes.reason || "Shelfline could not be reached.",
      };
      return {
        configured: true,
        stats: statsRes.ok ? statsRes.stats : [],
        channels: channelsRes.ok ? channelsRes.channels : [],
      };
    } catch {
      sources.shelfline = { ok: false, configured: false, note: "Shelfline could not be reached." };
      return { configured: false, stats: [], channels: [] };
    }
  }

  const [sales, products, videoDrafts, videoLinks, shelflineData, channels] = await Promise.all([
    readOrders(),
    readStock(),
    readVideoDrafts(),
    readVideoLinks(),
    readShelfline(),
    channelVideos.listChannels().catch(() => []),
  ]);

  return {
    sales,
    products,
    videoDrafts,
    videoLinks,
    shelflineStats: shelflineData.stats,
    shelflineChannels: shelflineData.channels,
    shelflineConfigured: shelflineData.configured,
    channels,
    sources,
  };
}

async function generateWeeklyMissionForTenant({ tenantId, env = process.env, fetchImpl = fetch, now = new Date(), timeZone } = {}) {
  const inputs = await loadWeeklyMissionInputs({ tenantId, env, fetchImpl, now });
  const mission = buildWeeklyMission({
    ...inputs,
    now,
    timeZone: timeZone || env.MORNING_RUN_TIMEZONE || DEFAULT_TIMEZONE,
  });
  return {
    mission: { ...mission, sources: inputs.sources },
    inputs,
  };
}

module.exports = {
  SHORT_WINDOW_DAYS,
  LONG_WINDOW_DAYS,
  MIN_RULE_DATA_POINTS,
  MAX_TASKS,
  NOT_ENOUGH_DATA_TEXT,
  inferItemType,
  summarizeSalesWindow,
  summarizeStock,
  summarizeShelfline,
  buildWeeklyMission,
  loadWeeklyMissionInputs,
  generateWeeklyMissionForTenant,
};

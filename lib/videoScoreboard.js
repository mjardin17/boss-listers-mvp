"use strict";
// lib/videoScoreboard.js
// Computes the "What sold from video" scoreboard from real video drafts,
// real link click counts, and real paid orders.
// Reuses attributeSale (lib/saleAttribution.js) and paidOrder/money (lib/ads/brain.js).
// Strictly real numbers only — if there is not enough sales data, says
// "Not enough sales yet" instead of guessing.

const { attributeSale } = require("./saleAttribution");
const { paidOrder, money } = require("./ads/brain");
const { joinStatsToVideos, bestVideoByViews, bestVideoBySales, hasKnownViews } = require("./videoStatsJoin");

const DEFAULT_TIMEZONE = "America/New_York";
const MIN_SALES_FOR_BEST_TIME = 2;
const NOT_ENOUGH_TEXT = "Not enough sales yet";

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

const ITEM_TYPE_LABELS = {
  trading_cards: "Trading cards",
  pokemon: "Trading cards",
  sports_cards: "Trading cards",
  other_cards: "Trading cards",
  cards: "Trading cards",
  hot_wheels: "Diecast",
  diecast: "Diecast",
  diecast_cars: "Diecast",
};

function normalizeItemType(rawType, channelNiche) {
  const key = String(rawType || channelNiche || "").trim().toLowerCase().replace(/\s+/g, "_");
  if (!key) return "Other";
  if (ITEM_TYPE_LABELS[key]) return ITEM_TYPE_LABELS[key];
  if (key.includes("card") || key.includes("pokemon")) return "Trading cards";
  if (key.includes("diecast") || key.includes("hot_wheel") || key.includes("hotwheel")) return "Diecast";
  return key
    .split("_")
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

function orderRevenue(order) {
  const total = Number(order?.total_price ?? order?.total ?? order?.amount);
  if (Number.isFinite(total) && total >= 0) return money(total);
  const items = Array.isArray(order?.order_items) ? order.order_items : [];
  let sum = 0;
  for (const it of items) {
    const sub = Number(it?.subtotal);
    if (Number.isFinite(sub) && sub >= 0) {
      sum += sub;
      continue;
    }
    const unit = Number(it?.unit_price ?? it?.price);
    const qty = Number(it?.quantity || 1);
    if (Number.isFinite(unit) && unit >= 0 && Number.isFinite(qty) && qty > 0) {
      sum += unit * qty;
    }
  }
  return money(sum);
}

function formatHour12(hour24) {
  const h = Number(hour24) % 24;
  if (h === 0) return "12 AM";
  if (h < 12) return `${h} AM`;
  if (h === 12) return "12 PM";
  return `${h - 12} PM`;
}

function extractDayAndHour(isoString, timeZone = DEFAULT_TIMEZONE) {
  const ms = Date.parse(isoString || "");
  if (!Number.isFinite(ms)) return null;
  const date = new Date(ms);
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      weekday: "long",
      hour: "numeric",
      hour12: false,
    }).formatToParts(date);
    const weekday = parts.find((p) => p.type === "weekday")?.value || DAY_NAMES[date.getUTCDay()];
    let hour = Number(parts.find((p) => p.type === "hour")?.value);
    if (hour === 24) hour = 0;
    const dayIndex = DAY_NAMES.indexOf(weekday);
    return {
      dayIndex: dayIndex >= 0 ? dayIndex : date.getUTCDay(),
      dayName: weekday,
      hour: Number.isFinite(hour) ? hour : date.getUTCHours(),
    };
  } catch {
    return {
      dayIndex: date.getUTCDay(),
      dayName: DAY_NAMES[date.getUTCDay()],
      hour: date.getUTCHours(),
    };
  }
}

function confidenceSummary(trackedSalesCount, inferredSalesCount) {
  if (trackedSalesCount > 0 && inferredSalesCount > 0) {
    return { confidence: "mixed", confidenceLabel: "Tracked + Inferred" };
  }
  if (trackedSalesCount > 0) {
    return { confidence: "tracked", confidenceLabel: "Tracked" };
  }
  if (inferredSalesCount > 0) {
    return { confidence: "inferred", confidenceLabel: "Inferred" };
  }
  return { confidence: "none", confidenceLabel: "No sales yet" };
}

function pickWinner(map) {
  const entries = [...map.values()].filter((e) => e.salesCount > 0);
  if (!entries.length) return null;
  entries.sort((a, b) => b.revenue - a.revenue || b.salesCount - a.salesCount || a.label.localeCompare(b.label));
  return entries[0];
}

/**
 * Build the complete scoreboard object from real drafts, real orders, and real link stats.
 */
function buildVideoScoreboard({ drafts = [], orders = [], links = [], stats = [], now = new Date(), timeZone = DEFAULT_TIMEZONE } = {}) {
  const nowDate = now instanceof Date ? now : new Date(now);
  const currentYear = nowDate.getUTCFullYear();
  const currentMonth = nowDate.getUTCMonth();

  const linkByDraftId = new Map();
  const linkByCode = new Map();
  for (const link of Array.isArray(links) ? links : []) {
    if (!link) continue;
    if (link.draftId) linkByDraftId.set(String(link.draftId), link);
    if (link.code) linkByCode.set(String(link.code), link);
  }

  const videoMap = new Map();
  for (const draft of Array.isArray(drafts) ? drafts : []) {
    if (!draft?.id) continue;
    const link =
      linkByDraftId.get(String(draft.id)) ||
      (draft.trackedLink?.code ? linkByCode.get(String(draft.trackedLink.code)) : null) ||
      null;
    const channelName = draft.channel?.name || "Unassigned";
    const channelNiche = draft.channel?.niche || null;
    const items = (Array.isArray(draft.items) ? draft.items : []).map((it) => ({
      id: it.id || null,
      sku: it.sku || null,
      title: it.title || "Untitled item",
      itemType: normalizeItemType(it.category || it.lane, channelNiche),
    }));
    const itemTypes = [...new Set(items.map((it) => it.itemType))];
    if (!itemTypes.length) itemTypes.push(normalizeItemType(null, channelNiche));

    const postedAt = draft.publishedAt || draft.postedAt || draft.createdAt || null;
    const clicksKnown = Boolean(link && typeof link.clicks === "number");

    videoMap.set(String(draft.id), {
      draftId: String(draft.id),
      title: draft.title || "Untitled video",
      channel: channelName,
      channelNiche,
      format: draft.format || "short",
      formatLabel: draft.formatLabel || (draft.format === "walkthrough" ? "Walkthrough" : "Short"),
      status: draft.status || "drafting",
      items,
      itemTypes,
      postedAt,
      shortUrl: draft.trackedLink?.shortUrl || link?.shortUrl || null,
      clicks: clicksKnown ? Number(link.clicks) : null,
      salesCount: 0,
      trackedSalesCount: 0,
      inferredSalesCount: 0,
      revenue: 0,
      confidence: "none",
      confidenceLabel: "No sales yet",
    });
  }

  const channelMonthStats = new Map();
  const itemTypeStats = new Map();
  const dayHourStats = new Map();

  let totalSales = 0;
  let trackedSales = 0;
  let inferredSales = 0;
  let totalRevenue = 0;

  for (const order of Array.isArray(orders) ? orders : []) {
    if (!paidOrder(order)) continue;
    const attr = attributeSale(order, [], { drafts });
    if (!attr || !attr.draftId) continue;
    const row = videoMap.get(String(attr.draftId));
    if (!row) continue;

    const rev = orderRevenue(order);
    const isTracked = attr.confidence === "tracked";

    row.salesCount += 1;
    if (isTracked) {
      row.trackedSalesCount += 1;
      trackedSales += 1;
    } else {
      row.inferredSalesCount += 1;
      inferredSales += 1;
    }
    row.revenue = money(row.revenue + rev);
    totalSales += 1;
    totalRevenue = money(totalRevenue + rev);

    // Best channel this month
    const soldMs = Date.parse(order.sold_at || order.created_at || "");
    if (Number.isFinite(soldMs)) {
      const soldDate = new Date(soldMs);
      if (soldDate.getUTCFullYear() === currentYear && soldDate.getUTCMonth() === currentMonth) {
        const key = row.channel;
        const cur = channelMonthStats.get(key) || { value: key, label: key, salesCount: 0, revenue: 0 };
        cur.salesCount += 1;
        cur.revenue = money(cur.revenue + rev);
        channelMonthStats.set(key, cur);
      }
    }

    // Best item type
    const primaryType = row.itemTypes[0] || "Other";
    const typeCur = itemTypeStats.get(primaryType) || { value: primaryType, label: primaryType, salesCount: 0, revenue: 0 };
    typeCur.salesCount += 1;
    typeCur.revenue = money(typeCur.revenue + rev);
    itemTypeStats.set(primaryType, typeCur);

    // Best day and hour to post (based on when the video was posted)
    const slot = extractDayAndHour(row.postedAt, timeZone);
    if (slot) {
      const slotKey = `${slot.dayIndex}:${slot.hour}`;
      const label = `${slot.dayName} at ${formatHour12(slot.hour)}`;
      const cur = dayHourStats.get(slotKey) || {
        value: slotKey,
        dayIndex: slot.dayIndex,
        dayName: slot.dayName,
        hour: slot.hour,
        label,
        salesCount: 0,
        revenue: 0,
      };
      cur.salesCount += 1;
      cur.revenue = money(cur.revenue + rev);
      dayHourStats.set(slotKey, cur);
    }
  }

  const videos = [...videoMap.values()].map((row) => ({
    ...row,
    ...confidenceSummary(row.trackedSalesCount, row.inferredSalesCount),
  }));

  videos.sort((a, b) => b.revenue - a.revenue || b.salesCount - a.salesCount || Date.parse(b.postedAt || 0) - Date.parse(a.postedAt || 0));

  // Real per-post stats from Shelfline joined by draftId: views, likes,
  // comments, watch time, and click-to-sale rate (sales ÷ views, only when
  // views are known). No stats -> those fields stay null.
  const joined = joinStatsToVideos(videos, stats);
  const knownViews = joined.filter((v) => hasKnownViews(v.views));
  const totalViews = knownViews.length ? knownViews.reduce((acc, v) => acc + Number(v.views), 0) : null;

  const bestChannelWinner = pickWinner(channelMonthStats);
  const bestItemTypeWinner = pickWinner(itemTypeStats);
  const bestDayHourWinner = totalSales >= MIN_SALES_FOR_BEST_TIME ? pickWinner(dayHourStats) : null;

  const knownClicks = videos.filter((v) => typeof v.clicks === "number");
  const totalClicks = knownClicks.length ? knownClicks.reduce((acc, v) => acc + v.clicks, 0) : null;

  return {
    generatedAt: nowDate.toISOString(),
    timeZone,
    totals: {
      totalVideos: videos.length,
      totalSales,
      trackedSales,
      inferredSales,
      totalRevenue,
      totalClicks,
      totalViews,
    },
    highlights: {
      bestChannelThisMonth: bestChannelWinner || {
        value: null,
        label: NOT_ENOUGH_TEXT,
        salesCount: 0,
        revenue: 0,
        notEnoughData: true,
      },
      bestItemType: bestItemTypeWinner || {
        value: null,
        label: NOT_ENOUGH_TEXT,
        salesCount: 0,
        revenue: 0,
        notEnoughData: true,
      },
      bestDayAndHour: bestDayHourWinner || {
        value: null,
        label: NOT_ENOUGH_TEXT,
        salesCount: 0,
        revenue: 0,
        notEnoughData: true,
      },
      bestVideoByViews: bestVideoByViews(joined) || {
        value: null,
        label: "No views counted yet",
        views: 0,
        salesCount: 0,
        revenue: 0,
        sampleSize: 0,
        notEnoughData: true,
      },
      bestVideoBySales: bestVideoBySales(joined) || {
        value: null,
        label: NOT_ENOUGH_TEXT,
        views: null,
        salesCount: 0,
        revenue: 0,
        sampleSize: joined.length,
        notEnoughData: true,
      },
    },
    videos: joined,
  };
}

module.exports = {
  DEFAULT_TIMEZONE,
  MIN_SALES_FOR_BEST_TIME,
  NOT_ENOUGH_TEXT,
  normalizeItemType,
  orderRevenue,
  extractDayAndHour,
  formatHour12,
  buildVideoScoreboard,
};

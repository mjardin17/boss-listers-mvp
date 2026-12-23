"use strict";
// lib/weeklyVideoCalendar.js
// Builds a week of video drafts from real stock and real orders:
//   - new_arrivals: newest in-stock items
//   - price_drops: items on sale / marked down from a higher prior price
//   - sitting_longest: oldest active in-stock items
//   - sold_out_recaps: recently sold-out items or recent paid orders
//   - best_of: highest-value / featured items for each channel's niche (from lib/channelVideos.js)
// Respects the learn loop's best days when >= 5 sales exist in a group.
// Everything lands as drafts (status: "drafting") in the existing videoDraft queue
// for one-tap Approve. Never publishes or uploads anything.

const path = require("node:path");
const fs = require("fs-extra");
const { listChannels, getCategoryMapping } = require("./channelVideos");
const { createDraft, listDrafts } = require("./videoDraft");
const { paidOrder } = require("./ads/brain");

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const DEFAULT_DAY_ORDER = [2, 4, 1, 3, 5, 6, 0]; // Tue, Thu, Mon, Wed, Fri, Sat, Sun

const BUCKET_META = {
  best_of: { label: "Best of", priority: 1, format: "short" },
  new_arrivals: { label: "New arrivals", priority: 2, format: "short" },
  price_drops: { label: "Price drops", priority: 3, format: "short" },
  sold_out_recaps: { label: "Sold-out recap", priority: 4, format: "short" },
  sitting_longest: { label: "Sitting longest", priority: 5, format: "short" },
};

function getCalendarsDir() {
  const dataDir = process.env.DATA_DIR || path.join(process.cwd(), "data");
  return path.join(dataDir, "videoCalendars");
}

function safeTenantKey(tenantId) {
  return String(tenantId || "default").replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64);
}

function clone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

/**
 * Standing safety rule: never include Base Set 2 Charizard 4/130 in any video.
 */
function isProtectedCharizard(item) {
  const blob = [
    item?.title,
    item?.set,
    item?.cardNumber,
    item?.card_details?.set,
    item?.card_details?.cardNumber,
    item?.description,
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  if (!blob.includes("charizard")) return false;
  return blob.includes("base set 2") || /\b4\s*\/\s*130\b/.test(blob);
}

/**
 * Compute Monday (YYYY-MM-DD) for the week containing `now`.
 */
function getMondayWeekStart(now = new Date()) {
  const d = now instanceof Date ? new Date(now.getTime()) : new Date(now);
  const utcDay = d.getUTCDay(); // 0=Sun..6=Sat
  const diffToMonday = utcDay === 0 ? -6 : 1 - utcDay;
  d.setUTCDate(d.getUTCDate() + diffToMonday);
  return d.toISOString().slice(0, 10);
}

function buildWeekDays(weekStart) {
  const base = new Date(`${weekStart}T12:00:00Z`);
  const days = [];
  for (let i = 0; i < 7; i += 1) {
    const d = new Date(base.getTime() + i * 86400000);
    const dayIndex = d.getUTCDay();
    days.push({
      offset: i,
      date: d.toISOString().slice(0, 10),
      dayIndex,
      dayName: DAY_NAMES[dayIndex],
    });
  }
  return days;
}

function detectCategoryKey(product) {
  const explicit = String(product?.category || product?.lane || "").trim().toLowerCase().replace(/\s+/g, "_");
  if (explicit) return explicit;
  const title = String(product?.title || "").toLowerCase();
  if (/\b(pokemon|pokémon|trading card|tcg|sportscard|baseball card|basketball card|football card|psa|bgs|cgc)\b/.test(title)) {
    return "trading_cards";
  }
  if (/\b(hot wheels|hotwheels|diecast|matchbox|majorette|greenlight)\b/.test(title)) {
    return "diecast";
  }
  return "";
}

function resolveChannelForProduct(product, channels = [], categoryMapping = {}) {
  const catKey = detectCategoryKey(product);
  const mappedGroup = catKey ? categoryMapping[catKey] || null : null;
  if (mappedGroup) {
    const match = channels.find(
      (c) =>
        String(c.group || "").toLowerCase() === String(mappedGroup).toLowerCase() ||
        String(c.name || "").toLowerCase() === String(mappedGroup).toLowerCase()
    );
    if (match) return match;
  }
  if (catKey.includes("card") || catKey.includes("pokemon")) {
    const cards = channels.find((c) => String(c.niche || "").toLowerCase() === "cards" || String(c.name || "").toLowerCase() === "cards");
    if (cards) return cards;
  }
  if (catKey.includes("diecast") || catKey.includes("hot_wheel")) {
    const diecast = channels.find((c) => String(c.niche || "").toLowerCase() === "diecast" || String(c.name || "").toLowerCase() === "diecast");
    if (diecast) return diecast;
  }
  const main = channels.find((c) => String(c.group || c.name || "").toLowerCase() === "main");
  return main || channels[0] || { id: "main", name: "Main", niche: "general", group: "Main", status: "not_connected" };
}

function toDraftItem(product) {
  const price = Number(product?.price ?? product?.priceMedian);
  const cat = detectCategoryKey(product) || product?.lane || product?.category || null;
  return {
    id: String(product.id || product.sku || `item-${Math.random().toString(36).slice(2, 8)}`),
    sku: product.sku || null,
    title: String(product.title || product.sku || "Untitled item").trim(),
    set: product.set || product.card_details?.set || null,
    cardNumber: product.cardNumber || product.card_details?.cardNumber || null,
    variant: product.variant || product.card_details?.variant || null,
    condition: product.condition || null,
    priceMedian: Number.isFinite(price) && price > 0 ? price : null,
    priceSource: product.priceSource || "store listing",
    lane: cat,
    category: cat,
    slug: product.slug || null,
    imageUrl: product.image_url || product.imageUrl || null,
    storeUrl: product.storeUrl || product.store_url || product.listing_url || product.listingUrl || null,
    description: product.description || "",
  };
}

function isInStockActive(p) {
  if (!p || isProtectedCharizard(p)) return false;
  if (p.status === "ended" || p.status === "archived" || p.status === "out_of_stock") return false;
  const qty = Number(p.quantity ?? 1);
  if (!Number.isFinite(qty) || qty <= 0) return false;
  return Boolean(String(p.title || "").trim());
}

function hasPriceDrop(p) {
  if (!isInStockActive(p)) return false;
  if (p.on_sale === true) return true;
  const price = Number(p.price);
  if (!Number.isFinite(price) || price <= 0) return false;
  for (const field of ["compare_at_price", "previous_price", "original_price", "old_price"]) {
    const prev = Number(p[field]);
    if (Number.isFinite(prev) && prev > price) return true;
  }
  return false;
}

function itemTimestampMs(p) {
  return Date.parse(p?.listed_at || p?.created_at || p?.updated_at || "") || 0;
}

function collectSoldOutRecapItems(products = [], orders = []) {
  const out = [];
  const seen = new Set();

  for (const p of products) {
    if (!p || isProtectedCharizard(p)) continue;
    if (p.status === "out_of_stock" || Number(p.quantity) === 0) {
      const key = String(p.sku || p.id || p.title || "").toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      out.push({ item: toDraftItem(p), ts: Date.parse(p.updated_at || p.created_at || "") || 0 });
    }
  }

  for (const o of orders) {
    if (!paidOrder(o)) continue;
    const ts = Date.parse(o.sold_at || o.created_at || "") || 0;
    for (const oi of Array.isArray(o.order_items) ? o.order_items : []) {
      const title = String(oi.title || oi.product_title || oi.sku || "").trim();
      if (!title) continue;
      const candidate = {
        id: oi.product_id || oi.id || oi.sku || title,
        sku: oi.sku || oi.product_sku || null,
        title,
        price: Number(oi.unit_price ?? oi.subtotal ?? o.total_price) || null,
      };
      if (isProtectedCharizard(candidate)) continue;
      const key = String(candidate.sku || candidate.title).toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ item: toDraftItem(candidate), ts });
    }
  }

  out.sort((a, b) => b.ts - a.ts);
  return out.slice(0, 3).map((x) => x.item);
}

/**
 * Pure planner: selects real stock items for the 5 buckets, assigns channels from
 * the channels registry, and schedules days respecting learnLoop.bestDaysByChannel
 * and learnLoop.bestDaysOverall.
 */
function planWeeklyCalendar({
  products = [],
  orders = [],
  channels = [],
  categoryMapping = {},
  learnLoop = null,
  now = new Date(),
  weekStart,
} = {}) {
  const nowDate = now instanceof Date ? now : new Date(now);
  const resolvedWeekStart = weekStart || getMondayWeekStart(nowDate);
  const weekDays = buildWeekDays(resolvedWeekStart);
  const safeChannels = Array.isArray(channels) && channels.length
    ? channels
    : [{ id: "main", name: "Main", niche: "general", group: "Main", status: "not_connected" }];

  const activeStock = (Array.isArray(products) ? products : []).filter(isInStockActive);
  const candidates = [];

  // 1. "Best of" per channel's niche (from channels registry)
  for (const ch of safeChannels) {
    const matching = activeStock
      .filter((p) => {
        const resolved = resolveChannelForProduct(p, safeChannels, categoryMapping);
        return resolved.name === ch.name;
      })
      .sort((a, b) => Number(Boolean(b.featured)) - Number(Boolean(a.featured)) || (Number(b.price) || 0) - (Number(a.price) || 0));

    if (matching.length) {
      candidates.push({
        bucket: "best_of",
        bucketLabel: `Best of ${ch.name}`,
        channel: ch,
        format: BUCKET_META.best_of.format,
        priority: BUCKET_META.best_of.priority,
        items: matching.slice(0, 3).map(toDraftItem),
        reason: `Top in-stock picks for ${ch.name}.`,
      });
    }
  }

  // 2. New arrivals (newest active stock)
  const newest = [...activeStock].sort((a, b) => itemTimestampMs(b) - itemTimestampMs(a));
  if (newest.length) {
    const chosenChannel = resolveChannelForProduct(newest[0], safeChannels, categoryMapping);
    const sameChannel = newest.filter((p) => resolveChannelForProduct(p, safeChannels, categoryMapping).name === chosenChannel.name);
    const picked = (sameChannel.length ? sameChannel : newest).slice(0, 3);
    candidates.push({
      bucket: "new_arrivals",
      bucketLabel: BUCKET_META.new_arrivals.label,
      channel: chosenChannel,
      format: BUCKET_META.new_arrivals.format,
      priority: BUCKET_META.new_arrivals.priority,
      items: picked.map(toDraftItem),
      reason: "Newest items added to real stock.",
    });
  }

  // 3. Price drops (only real on_sale or reduced-price stock)
  const dropped = activeStock
    .filter(hasPriceDrop)
    .sort((a, b) => (Number(b.compare_at_price || b.previous_price || b.price || 0) - Number(b.price || 0)) - (Number(a.compare_at_price || a.previous_price || a.price || 0) - Number(a.price || 0)));
  if (dropped.length) {
    const chosenChannel = resolveChannelForProduct(dropped[0], safeChannels, categoryMapping);
    candidates.push({
      bucket: "price_drops",
      bucketLabel: BUCKET_META.price_drops.label,
      channel: chosenChannel,
      format: BUCKET_META.price_drops.format,
      priority: BUCKET_META.price_drops.priority,
      items: dropped.slice(0, 3).map(toDraftItem),
      reason: "Real price drops and on-sale stock.",
    });
  }

  // 4. Sold-out recaps (out-of-stock items or recent paid orders)
  const soldOutItems = collectSoldOutRecapItems(products, orders);
  if (soldOutItems.length) {
    const chosenChannel = resolveChannelForProduct(soldOutItems[0], safeChannels, categoryMapping);
    candidates.push({
      bucket: "sold_out_recaps",
      bucketLabel: BUCKET_META.sold_out_recaps.label,
      channel: chosenChannel,
      format: BUCKET_META.sold_out_recaps.format,
      priority: BUCKET_META.sold_out_recaps.priority,
      items: soldOutItems,
      reason: "Recap of what recently sold out.",
    });
  }

  // 5. Items sitting longest (oldest active stock)
  const oldest = [...activeStock]
    .filter((p) => itemTimestampMs(p) > 0)
    .sort((a, b) => itemTimestampMs(a) - itemTimestampMs(b));
  const sittingPool = oldest.length ? oldest : [...activeStock].reverse();
  if (sittingPool.length) {
    const chosenChannel = resolveChannelForProduct(sittingPool[0], safeChannels, categoryMapping);
    candidates.push({
      bucket: "sitting_longest",
      bucketLabel: BUCKET_META.sitting_longest.label,
      channel: chosenChannel,
      format: BUCKET_META.sitting_longest.format,
      priority: BUCKET_META.sitting_longest.priority,
      items: sittingPool.slice(0, 3).map(toDraftItem),
      reason: "Items sitting longest in stock that deserve a fresh look.",
    });
  }

  // Assign each candidate to a day in the week, respecting learnLoop bestDays first
  candidates.sort((a, b) => a.priority - b.priority);
  const usedDayIndices = new Set();
  let usedLearnLoopDays = false;

  const slots = [];
  for (const cand of candidates.slice(0, 7)) {
    const channelBest = (learnLoop?.bestDaysByChannel?.[cand.channel.name] || []).map((d) => d.dayIndex);
    const overallBest = (learnLoop?.bestDaysOverall || []).map((d) => d.dayIndex);
    const preferredOrder = [...new Set([...channelBest, ...overallBest, ...DEFAULT_DAY_ORDER])];

    const pickedDayIndex = preferredOrder.find((idx) => !usedDayIndices.has(idx));
    const dayObj = weekDays.find((d) => d.dayIndex === pickedDayIndex) || weekDays[slots.length % 7];
    usedDayIndices.add(dayObj.dayIndex);

    const cameFromChannelLearn = channelBest.includes(dayObj.dayIndex);
    const cameFromOverallLearn = !cameFromChannelLearn && overallBest.includes(dayObj.dayIndex);
    if (cameFromChannelLearn || cameFromOverallLearn) usedLearnLoopDays = true;

    const scheduleNote = cameFromChannelLearn
      ? `Placed on ${dayObj.dayName} (learn loop top day for ${cand.channel.name}).`
      : cameFromOverallLearn
        ? `Placed on ${dayObj.dayName} (learn loop top day overall).`
        : `Scheduled for ${dayObj.dayName}.`;

    slots.push({
      slotKey: `${resolvedWeekStart}:${cand.bucket}:${cand.channel.name}`,
      weekStart: resolvedWeekStart,
      scheduledDate: dayObj.date,
      dayIndex: dayObj.dayIndex,
      dayName: dayObj.dayName,
      bucket: cand.bucket,
      bucketLabel: cand.bucketLabel,
      channel: {
        id: cand.channel.id,
        name: cand.channel.name,
        niche: cand.channel.niche,
        group: cand.channel.group,
        status: cand.channel.status,
      },
      format: cand.format,
      items: cand.items,
      reason: cand.reason,
      scheduleNote,
      draftId: null,
      status: "planned",
    });
  }

  slots.sort((a, b) => a.scheduledDate.localeCompare(b.scheduledDate));

  return {
    weekStart: resolvedWeekStart,
    generatedAt: nowDate.toISOString(),
    usedLearnLoopDays,
    bestDaysApplied: [
      ...(learnLoop?.bestDaysOverall || []).map((d) => d.dayName),
    ],
    slots,
  };
}

function calendarFilePath(tenantId, weekStart) {
  return path.join(getCalendarsDir(), `${safeTenantKey(tenantId)}-${weekStart}.json`);
}

/**
 * Build the weekly calendar and land every slot as a draft in the existing
 * videoDraft queue (status: "drafting"). Idempotent per weekStart + bucket + channel.
 * Strictly draft-only: never approves or publishes.
 */
async function buildWeeklyCalendarDrafts({
  tenantId,
  ownerUserId = null,
  products = [],
  orders = [],
  channels,
  categoryMapping,
  learnLoop = null,
  now = new Date(),
  weekStart,
  fetchImpl = fetch,
} = {}) {
  if (!tenantId) throw new Error("tenantId is required.");

  const resolvedChannels = channels || (await listChannels());
  const resolvedMapping = categoryMapping || (await getCategoryMapping());

  const plan = planWeeklyCalendar({
    products,
    orders,
    channels: resolvedChannels,
    categoryMapping: resolvedMapping,
    learnLoop,
    now,
    weekStart,
  });

  const existingDrafts = await listDrafts(tenantId, 300);
  const existingByKey = new Map();
  for (const d of existingDrafts) {
    if (d.calendarWeekStart && d.calendarBucket && d.channel?.name) {
      existingByKey.set(`${d.calendarWeekStart}:${d.calendarBucket}:${d.channel.name}`, d);
    }
  }

  const createdDrafts = [];
  let skippedExisting = 0;

  for (const slot of plan.slots) {
    const existing = existingByKey.get(slot.slotKey);
    if (existing) {
      slot.draftId = existing.id;
      slot.status = existing.status;
      slot.draftTitle = existing.title;
      slot.trackedUrl = existing.trackedLink?.shortUrl || null;
      skippedExisting += 1;
      continue;
    }

    const draft = await createDraft({
      items: slot.items,
      channel: slot.channel,
      format: slot.format,
      tenantId,
      ownerUserId,
      fetchImpl,
      scheduledFor: slot.scheduledDate,
      calendarBucket: slot.bucket,
      calendarWeekStart: slot.weekStart,
      calendarReason: `${slot.bucketLabel}: ${slot.reason}`,
    });

    slot.draftId = draft.id;
    slot.status = draft.status;
    slot.draftTitle = draft.title;
    slot.trackedUrl = draft.trackedLink?.shortUrl || null;
    createdDrafts.push(draft);
  }

  const saved = {
    tenantId,
    ...plan,
    draftOnly: true,
    updatedAt: new Date().toISOString(),
  };

  await fs.ensureDir(getCalendarsDir());
  await fs.writeJson(calendarFilePath(tenantId, plan.weekStart), saved, { spaces: 2 });

  return {
    calendar: clone(saved),
    createdDrafts,
    skippedExisting,
  };
}

/**
 * Load the saved calendar for a tenant and hydrate live draft statuses from the queue.
 */
async function getSavedWeeklyCalendar(tenantId, weekStart = getMondayWeekStart()) {
  const file = calendarFilePath(tenantId, weekStart);
  let saved = null;
  try {
    saved = await fs.readJson(file);
  } catch (err) {
    if (err.code === "ENOENT") return null;
    throw err;
  }

  const drafts = await listDrafts(tenantId, 300);
  const byId = new Map(drafts.map((d) => [d.id, d]));

  const slots = (saved.slots || []).map((slot) => {
    const live = slot.draftId ? byId.get(slot.draftId) : null;
    return {
      ...slot,
      status: live ? live.status : slot.status,
      draftTitle: live ? live.title : slot.draftTitle,
      trackedUrl: live?.trackedLink?.shortUrl || slot.trackedUrl || null,
    };
  });

  return clone({ ...saved, slots });
}

// JOB-STOCK-COMMERCIALS step 5: stock commercial drafts shown in the weekly
// calendar like other drafts. Pure mapping from saved drafts to slot-shaped
// entries. Nothing here schedules anything: scheduledFor is only ever read
// from the draft (set by Joshua via the existing draft flow), never invented.
function stockCommercialDraftEntries(drafts = []) {
  return (Array.isArray(drafts) ? drafts : [])
    .filter((d) => d && d.kind === "stock-commercial")
    .map((d) => {
      const stock = d.stockCommercial || {};
      const scheduledDate = d.scheduledFor ? String(d.scheduledFor).slice(0, 10) : null;
      const dayName = scheduledDate && Number.isFinite(Date.parse(`${scheduledDate}T12:00:00Z`))
        ? DAY_NAMES[new Date(`${scheduledDate}T12:00:00Z`).getUTCDay()]
        : "No slot set";
      return {
        slotKey: `stock-commercial-${d.id}`,
        draftId: d.id,
        draftTitle: d.title || "Stock commercial",
        title: d.title || "Stock commercial",
        status: d.status || "drafting",
        bucket: "stock_commercial",
        bucketLabel: stock.mode === "roundup" ? "Stock roundup" : "Stock commercial",
        kind: "stock-commercial",
        mode: stock.mode || null,
        backgroundId: stock.backgroundId || null,
        backgroundLabel: stock.backgroundLabel || null,
        previewFrame: stock.previewFrame || null,
        channel: d.channel || { name: "Channel not set" },
        format: d.format || "short",
        formatLabel: d.formatLabel || "",
        items: (Array.isArray(d.items) ? d.items : []).map((it) => ({
          id: it.id,
          sku: it.sku || null,
          title: it.title,
          priceMedian: it.priceMedian ?? null,
        })),
        trackedUrl: d.trackedLink?.shortUrl || null,
        scheduledFor: d.scheduledFor || null,
        scheduledDate,
        dayName,
        weekStart: scheduledDate ? getMondayWeekStart(new Date(`${scheduledDate}T12:00:00Z`)) : null,
        createdAt: d.createdAt || null,
        reason:
          stock.mode === "roundup"
            ? `Roundup stock commercial on the ${stock.backgroundLabel || "stock"} background.`
            : `Stock commercial on the ${stock.backgroundLabel || "stock"} background.`,
        scheduleNote: scheduledDate ? "Slot set by Joshua" : "No slot set yet — draft only, nothing is scheduled.",
      };
    });
}

module.exports = {
  BUCKET_META,
  DEFAULT_DAY_ORDER,
  isProtectedCharizard,
  getMondayWeekStart,
  buildWeekDays,
  resolveChannelForProduct,
  planWeeklyCalendar,
  buildWeeklyCalendarDrafts,
  getSavedWeeklyCalendar,
  stockCommercialDraftEntries,
};

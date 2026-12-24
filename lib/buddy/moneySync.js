"use strict";
// lib/buddy/moneySync.js
// Shared pure formatting, validation, and summarization helpers for the Buddy
// Money & Sync tools (Step 5). Every real operation delegates to the exact same
// modules the API routes call:
//   - lib/inventorySyncService.js (InventorySyncService, runEbayInventorySync, runShopifyInventorySync, runWhatnotInventorySync, describeSyncRun)
//   - lib/stockSyncScheduler.js (getScheduleStatus, describeSchedule)
//   - lib/buddy/syncProof.js (readLastSyncReport, formatSyncReportLine)
//   - lib/buddy/pricingReview.js & lib/buddy/repricing.js (pricing, validMargin)
//   - lib/buddy/shippingSaver.js & lib/buddy/labelBuyer.js (snapshot, parcelFor, decide, approveAndBuy)
//   - lib/liveMarket/shippingRiskModel.ts (estimateShippingRisk)
//   - lib/trueProfit.js & lib/ebayFinances.js (loadTrueProfit, feedProfit, groupByWeek, readUnsureMatches, decideSaleMatch)
//   - lib/costs.js (missingCostProducts, suggestCostFor, parseCost)
//   - lib/stockAlerts.js (validateThreshold, DEFAULT_STOCK_ALERT_THRESHOLD)
//   - lib/weeklyMissionStore.js & lib/weeklyMissionDrafts.js (approveMission, declineMission, createDraftsForMission)
//   - lib/research/cardTeam.js & lib/cardPricingEbay.js (TIERS, buildSearchQuery)
//   - lib/listingGuards.js (findBlockedListing)
//
// Hard rules:
//   - Repricing is SUGGESTIONS ONLY: never set a price without Joshua giving the
//     exact number and confirming the Confirm card.
//   - Shipping labels are NEVER bought without the Confirm card.
//   - Base Set 2 Charizard 4/130 stays blocked everywhere via lib/listingGuards.js.

const { paidOrder, waitsToShip } = require("../ads/brain");
const { parcelFor } = require("./shippingSaver");
const { findBlockedListing } = require("../listingGuards");
const { describeSyncRun } = require("../inventorySyncService");
const { describeSchedule } = require("../stockSyncScheduler");
const { formatSyncReportLine } = require("./syncProof");
const { buildSearchQuery } = require("../cardPricingEbay");
const { TIERS: CARD_TIERS } = require("../research/cardTeam");

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

const ALLOWED_ORDER_STATUSES = new Set([
  "pending",
  "paid",
  "processing",
  "shipped",
  "delivered",
  "cancelled",
  "refunded",
  "partially_refunded",
  "on_hold",
]);

const SYNC_SITES = new Set(["ebay", "shopify", "whatnot", "all"]);
const OUTBOUND_SYNC_SITES = new Set(["facebook", "instagram", "shopify"]);

function orderAmount(order) {
  if (!order || typeof order !== "object") return 0;
  const direct = [order.order_total, order.total, order.total_amount, order.total_price]
    .map(Number)
    .find((n) => Number.isFinite(n));
  if (direct !== undefined) return round2(direct);
  return round2(
    (order.order_items || []).reduce(
      (sum, line) => sum + (Number(line.price || line.unit_price) || 0) * (Number(line.quantity) || 1),
      0,
    ),
  );
}

/**
 * Summarize real orders with optional status / marketplace / search filters
 * matching GET /api/orders and GET /api/orders/[id].
 */
function summarizeOrders(orders = [], filters = {}) {
  const statusFilter = String(filters.status || "").trim().toLowerCase();
  const marketplaceFilter = String(filters.marketplace || "").trim().toLowerCase();
  const searchFilter = String(filters.search || "").trim().toLowerCase();
  const limit = Math.min(Math.max(Number(filters.limit) || 20, 1), 50);

  const filtered = (Array.isArray(orders) ? orders : []).filter((order) => {
    if (!order || typeof order !== "object") return false;
    if (statusFilter) {
      const orderStatus = String(order.order_status || order.fulfillment_status || "").toLowerCase();
      if (statusFilter === "unshipped" || statusFilter === "to_ship") {
        if (!waitsToShip(order)) return false;
      } else if (orderStatus !== statusFilter) {
        return false;
      }
    }
    if (marketplaceFilter && String(order.marketplace || "").toLowerCase() !== marketplaceFilter) {
      return false;
    }
    if (searchFilter) {
      const haystack = [
        order.id,
        order.marketplace_order_id,
        order.marketplace,
        order.tracking_number,
        order.carrier,
        order.buyer_name,
        ...(order.order_items || []).flatMap((it) => [it.title, it.product_title, it.sku, it.product_sku]),
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      if (!haystack.includes(searchFilter)) return false;
    }
    return true;
  });

  const byMarketplace = {};
  let paidCount = 0;
  let paidRevenue = 0;
  let unshippedCount = 0;

  for (const order of filtered) {
    const site = String(order.marketplace || "unknown").toLowerCase();
    if (!byMarketplace[site]) {
      byMarketplace[site] = { orders: 0, paidOrders: 0, revenue: 0, unshipped: 0 };
    }
    byMarketplace[site].orders += 1;
    const isPaid = paidOrder(order);
    const amount = orderAmount(order);
    if (isPaid) {
      paidCount += 1;
      paidRevenue = round2(paidRevenue + amount);
      byMarketplace[site].paidOrders += 1;
      byMarketplace[site].revenue = round2(byMarketplace[site].revenue + amount);
    }
    if (waitsToShip(order)) {
      unshippedCount += 1;
      byMarketplace[site].unshipped += 1;
    }
  }

  const rows = filtered.slice(0, limit).map((order) => ({
    id: order.id || null,
    marketplaceOrderId: order.marketplace_order_id || null,
    marketplace: order.marketplace || "unknown",
    orderStatus: order.order_status || "unknown",
    fulfillmentStatus: order.fulfillment_status || null,
    paid: paidOrder(order),
    waitsToShip: waitsToShip(order),
    total: orderAmount(order),
    soldAt: order.sold_at || order.created_at || null,
    shippedAt: order.shipped_at || null,
    trackingNumber: order.tracking_number || null,
    carrier: order.carrier || null,
    notes: order.notes || null,
    items: (order.order_items || []).map((line) => ({
      sku: line.sku || line.product_sku || null,
      title: line.title || line.product_title || line.sku || "Item",
      quantity: Number(line.quantity) || 1,
      price: Number(line.unit_price ?? line.price ?? 0) || 0,
    })),
  }));

  return {
    totalMatched: filtered.length,
    paidOrders: paidCount,
    revenue: paidRevenue,
    unshippedCount,
    byMarketplace,
    orders: rows,
    truncated: filtered.length > rows.length,
  };
}

/**
 * Validate fields for updating an order (same fields as PATCH /api/orders/[id]).
 */
function validateOrderUpdate(input = {}) {
  const rawStatus = input.orderStatus ?? input.order_status;
  const rawTracking = input.trackingNumber ?? input.tracking_number;
  const rawCarrier = input.carrier;
  const rawNotes = input.notes;

  const changes = {};
  if (rawStatus !== undefined && rawStatus !== null && String(rawStatus).trim() !== "") {
    const status = String(rawStatus).trim().toLowerCase();
    if (!ALLOWED_ORDER_STATUSES.has(status)) {
      return {
        ok: false,
        error: `Unsupported order status "${status}". Choose one of: ${[...ALLOWED_ORDER_STATUSES].join(", ")}.`,
      };
    }
    changes.order_status = status;
  }
  if (rawTracking !== undefined && rawTracking !== null && String(rawTracking).trim() !== "") {
    const tracking = String(rawTracking).trim();
    if (tracking.length > 100 || !/^[A-Za-z0-9._ -]{3,100}$/.test(tracking)) {
      return { ok: false, error: "Tracking number must be 3–100 letters, numbers, spaces, or dashes." };
    }
    changes.tracking_number = tracking;
  }
  if (rawCarrier !== undefined && rawCarrier !== null && String(rawCarrier).trim() !== "") {
    const carrier = String(rawCarrier).trim();
    if (carrier.length > 60) return { ok: false, error: "Carrier name must be 60 characters or less." };
    changes.carrier = carrier;
  }
  if (rawNotes !== undefined) {
    if (rawNotes === null) {
      changes.notes = null;
    } else {
      const notes = String(rawNotes).trim();
      if (notes.length > 2000) return { ok: false, error: "Order notes must be 2,000 characters or less." };
      changes.notes = notes;
    }
  }
  if (!Object.keys(changes).length) {
    return { ok: false, error: "Give at least one order field to update (orderStatus, trackingNumber, carrier, or notes)." };
  }
  return { ok: true, changes };
}

/**
 * Summarize per-stage and per-site stock counts from real products + marketplace counts.
 */
function summarizeStockCounts(products = [], marketplaceInventoryCounts = null) {
  const byStatus = {};
  const bySource = {};
  let totalUnits = 0;
  let linkedToEbay = 0;
  let missingCostCount = 0;
  let missingPriceCount = 0;

  for (const product of Array.isArray(products) ? products : []) {
    if (!product || typeof product !== "object") continue;
    const status = String(product.status || "unknown");
    byStatus[status] = (byStatus[status] || 0) + 1;
    const source = String(product.source || "manual").toLowerCase();
    bySource[source] = (bySource[source] || 0) + 1;
    totalUnits += Math.max(0, Number(product.quantity) || 0);
    if (product.ebay_listing_id) linkedToEbay += 1;
    if (product.cost == null || product.cost === "") missingCostCount += 1;
    if (!(Number(product.price) > 0)) missingPriceCount += 1;
  }

  return {
    totalItems: Array.isArray(products) ? products.length : 0,
    totalUnits,
    byStatus,
    bySource,
    linkedToEbay,
    missingCostCount,
    missingPriceCount,
    marketplaceInventoryCounts:
      marketplaceInventoryCounts && typeof marketplaceInventoryCounts === "object"
        ? marketplaceInventoryCounts
        : bySource,
  };
}

/**
 * Format stock sync status using the exact helpers from GET /api/inventory/ebay-sync-status
 * (describeSyncRun, describeSchedule, formatSyncReportLine).
 */
function formatSyncStatusPayload({
  lastSync = null,
  syncHistory = [],
  marketplaceInventoryCounts = null,
  schedule = null,
  localReport = null,
  nowMs = Date.now(),
} = {}) {
  const parseList = (value) => {
    if (Array.isArray(value)) return value;
    if (typeof value === "string") {
      try {
        const parsed = JSON.parse(value);
        return Array.isArray(parsed) ? parsed : [];
      } catch {
        return [];
      }
    }
    return [];
  };

  let formattedLastSync = null;
  if (lastSync) {
    const runInfo = describeSyncRun(lastSync);
    const startedMs = Date.parse(lastSync.started_at || "");
    const minutesSinceSync = Number.isFinite(startedMs) ? Math.max(0, Math.floor((nowMs - startedMs) / 60000)) : null;
    formattedLastSync = {
      startedAt: lastSync.started_at || null,
      finishedAt: lastSync.finished_at || null,
      status: lastSync.status || "unknown",
      marketplace: lastSync.marketplace || "ebay",
      trigger: lastSync.trigger_source || "manual",
      itemsSeen: lastSync.items_seen ?? 0,
      itemsUpserted: lastSync.items_upserted ?? 0,
      itemsCreated: lastSync.items_created ?? 0,
      itemsUpdated: lastSync.items_updated ?? 0,
      itemsSkipped: lastSync.items_skipped ?? 0,
      errors: parseList(lastSync.errors),
      conflicts: parseList(lastSync.conflicts),
      attempt: runInfo.attempt,
      lastError: runInfo.lastError,
      minutesSinceSync,
    };
  }

  const formattedSchedule = schedule
    ? { ...schedule, text: schedule.text || describeSchedule(schedule) }
    : null;

  const formattedHistory = (Array.isArray(syncHistory) ? syncHistory : []).slice(0, 10).map((log) => {
    const info = describeSyncRun(log);
    return {
      startedAt: log.started_at || null,
      finishedAt: log.finished_at || null,
      status: log.status || "unknown",
      marketplace: log.marketplace || "ebay",
      itemsUpserted: log.items_upserted ?? 0,
      itemsCreated: log.items_created ?? 0,
      itemsUpdated: log.items_updated ?? 0,
      attempt: info.attempt,
      lastError: info.lastError,
    };
  });

  return {
    lastSync: formattedLastSync,
    marketplaceInventoryCounts: marketplaceInventoryCounts || null,
    schedule: formattedSchedule,
    syncHistory: formattedHistory,
    localSyncReport: localReport || null,
    localSyncReportLine: formatSyncReportLine(localReport),
  };
}

/**
 * Format repricing proposals strictly as SUGGESTIONS ONLY.
 * Filters out any blocked listing (e.g., Base Set 2 Charizard 4/130).
 */
function formatRepricingSuggestions(snapshot, { sku } = {}) {
  const items = Array.isArray(snapshot?.items) ? snapshot.items : [];
  const wantedSku = sku ? String(sku).trim().toLowerCase() : "";
  const suggestions = [];
  let blockedFiltered = 0;

  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    if (findBlockedListing({ title: item.title, sku: item.sku })) {
      blockedFiltered += 1;
      continue;
    }
    if (wantedSku && String(item.sku || "").trim().toLowerCase() !== wantedSku) continue;
    suggestions.push({
      id: item.id || null,
      state: item.state || "pending",
      kind: item.kind || "price",
      sku: item.sku || null,
      title: item.title || item.sku || "Listing",
      platform: item.platform || "unknown",
      listingId: item.listingId || null,
      currentPrice: item.from ?? null,
      suggestedPrice: item.to ?? null,
      marginFloor: item.floor ?? null,
      marginPct: item.marginPct ?? snapshot?.marginPct ?? null,
      soldCount: item.soldCount ?? null,
      soldMedian: item.soldMedian ?? null,
      askingMedian: item.askingMedian ?? null,
      estimatedProfit: item.estimatedProfit ?? null,
      newTitleSuggestion: item.newTitle || null,
      reason: item.reason || "",
      manualOnly: true,
    });
  }

  return {
    date: snapshot?.date || null,
    marginPct: snapshot?.marginPct ?? null,
    totalSuggestions: suggestions.length,
    pendingCount: suggestions.filter((s) => s.state === "pending").length,
    blockedFiltered,
    suggestions,
    suggestOnlyPolicy:
      "Suggestions only — Buddy never sets a price from repricing suggestions. Joshua must give the exact number he wants and confirm the Confirm card.",
  };
}

/**
 * Combine today's stored shipping plans with unshipped paid orders and missing
 * parcel diagnostics using the exact `parcelFor` helper from lib/buddy/shippingSaver.js.
 */
function summarizeShippingPlans({ snapshot = null, orders = [], products = [], dailyLabelCap = null, spentToday = 0 } = {}) {
  const items = Array.isArray(snapshot?.items) ? snapshot.items : [];
  const normalizedPlans = items.map((row) => {
    const plan = row.plan && typeof row.plan === "object" ? row.plan : row;
    return {
      id: row.id || null,
      state: row.state || "pending",
      marketplace: plan.marketplace || "ebay",
      marketplaceOrderId: plan.marketplaceOrderId || null,
      destination: plan.destination || null,
      carrier: plan.carrier || null,
      rateService: plan.rateService || null,
      rateId: plan.rateId || null,
      rateDays: plan.rateDays ?? null,
      labelCost: plan.labelCost ?? null,
      buyerPaidShipping: plan.buyerPaidShipping ?? null,
      saving: plan.saving ?? null,
      savingVsEbay: plan.savingVsEbay ?? null,
      promiseDate: plan.promiseDate || null,
      estimated: Boolean(plan.estimated),
      buyable: row.state === "pending" && !plan.estimated && Boolean(plan.rateId),
      parcel: plan.parcel || null,
      reason: plan.reason || "",
    };
  });

  const productBySku = new Map((Array.isArray(products) ? products : []).map((p) => [p.sku, p]));
  const unshipped = (Array.isArray(orders) ? orders : []).filter((o) => waitsToShip(o));
  const missingParcels = [];
  for (const order of unshipped) {
    const check = parcelFor(order, productBySku);
    if (check?.skip) {
      missingParcels.push({
        orderId: order.marketplace_order_id || order.id || null,
        marketplace: order.marketplace || "unknown",
        reason: check.skip,
      });
    }
  }

  const pendingBuyable = normalizedPlans.filter((p) => p.buyable);
  const pendingEstimated = normalizedPlans.filter((p) => p.state === "pending" && p.estimated);

  return {
    date: snapshot?.date || null,
    dailyLabelCap: dailyLabelCap == null ? null : round2(dailyLabelCap),
    spentToday: round2(spentToday),
    remainingCap: dailyLabelCap == null ? null : round2(Math.max(0, Number(dailyLabelCap) - Number(spentToday || 0))),
    unshippedOrderCount: unshipped.length,
    plans: normalizedPlans,
    pendingBuyableCount: pendingBuyable.length,
    pendingEstimatedCount: pendingEstimated.length,
    missingParcels,
    note: pendingBuyable.length
      ? "No label has been bought yet. Use propose_shipping_label to show a Confirm card before buying any Shippo label."
      : "No buyable Shippo label plans are pending right now. Nothing was bought.",
  };
}

/**
 * Build the exact "See sold on eBay" URL used in BatchIntake.js (commit c3ca996)
 * and lib/research/cardTeam.js. Strictly read-only, never sets a price.
 */
function cleanEbayQuery(query) {
  return String(query || "").replace(/\s+/g, " ").trim().slice(0, 80);
}

function buildEbaySearchLink(query) {
  const clean = cleanEbayQuery(query);
  if (!clean) return null;
  return `https://www.ebay.com/sch/i.html?_nkw=${encodeURIComponent(clean)}`;
}

function buildEbaySoldLink(query) {
  const search = buildEbaySearchLink(query);
  return search ? `${search}&LH_Sold=1&LH_Complete=1` : null;
}

function buildPriceChartingLink(query) {
  const clean = cleanEbayQuery(query);
  if (!clean) return null;
  return `https://www.pricecharting.com/search-products?type=prices&q=${encodeURIComponent(clean)}`;
}

function buildCardGradeSoldLinks(card) {
  if (!card || typeof card !== "object") return [];
  const base = {
    player: card.player || "",
    set: card.set || "",
    cardNumber: card.cardNumber || "",
    parallel: card.parallel || "",
    year: card.year || "",
    autograph: Boolean(card.autograph),
  };
  if (!base.player && !base.set && !base.cardNumber) return [];
  return CARD_TIERS.map((tier) => {
    const q = buildSearchQuery({ ...base, ...tier.fields });
    return {
      label: tier.label,
      query: q,
      soldUrl: buildEbaySoldLink(q),
      searchUrl: buildEbaySearchLink(q),
      priceChartingUrl: buildPriceChartingLink(q),
    };
  });
}

module.exports = {
  ALLOWED_ORDER_STATUSES,
  SYNC_SITES,
  OUTBOUND_SYNC_SITES,
  orderAmount,
  summarizeOrders,
  validateOrderUpdate,
  summarizeStockCounts,
  formatSyncStatusPayload,
  formatRepricingSuggestions,
  summarizeShippingPlans,
  cleanEbayQuery,
  buildEbaySearchLink,
  buildEbaySoldLink,
  buildPriceChartingLink,
  buildCardGradeSoldLinks,
};

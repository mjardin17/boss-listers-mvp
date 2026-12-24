"use strict";
// Fake-client tests for Step 5 Money & Sync Buddy tools:
//   - orders_list & propose_order_update (plus confirm.ts order_update)
//   - sales_profit_summary & set_item_cost
//   - stock_counts_and_sync_status, run_stock_sync, propose_outbound_stock_sync, stock_alerts
//   - repricing_suggestions (SUGGEST ONLY — refuses approve/apply/set_price; blocks Charizard; margin floor & decline)
//   - shipping_plan & propose_shipping_label (missing parcels, shipping risk, cap checks, Confirm card only)
//   - ebay_sold_link (query, stock SKU, Lounge draft, card grades — strictly read-only)
//   - weekly_mission read/approve/decline
//   - propose_price non-owner price source refusal & Base Set 2 Charizard 4/130 block
//
// Zero real network calls, zero real Supabase/eBay/Shippo calls, zero secrets.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { loadTsModule } = require("../scripts/helpers/load-ts");

const auth = require("../lib/requireSession");
const supabaseInventory = require("../lib/supabaseInventory");
const { checkedLabel, plainData } = require("../lib/buddy/turnData");
const moneySync = require("../lib/buddy/moneySync");
const tools = loadTsModule("lib/buddy/tools.ts");

const NOW_MS = Date.parse("2026-12-23T20:00:00.000Z");

function makeTempEnv(t) {
  const prevEnv = { ...process.env };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "buddy-money-sync-test-"));
  process.env.DATA_DIR = path.join(dir, "data");
  process.env.BUDDY_CHAT_DIR = path.join(dir, "buddy-chat");
  t.after(() => {
    process.env = prevEnv;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

function makeFakeDeps(overrides = {}) {
  const calls = {
    ebaySync: [],
    shopifySync: [],
    whatnotSync: [],
    outboundPreview: [],
    costUpdates: [],
    matchDecisions: [],
    marginConfigs: [],
    repricingDeclines: [],
    shippingDeclines: [],
    alertUpdates: [],
    alertSettingsUpdates: [],
    missionApproves: 0,
    missionDeclines: 0,
  };

  const products = [
    {
      sku: "HW-001",
      title: "Hot Wheels 67 Camaro Red",
      price: 14.99,
      quantity: 3,
      status: "active",
      source: "ebay",
      ebay_listing_id: "112233445566",
      cost: 4.5,
      weight_lb: 0.5,
      length_in: 6,
      width_in: 4,
      height_in: 2,
      updated_at: "2026-12-20T12:00:00.000Z",
    },
    {
      sku: "CARD-002",
      title: "1999 Pokemon Jungle Pikachu 60/64",
      price: 8.5,
      quantity: 1,
      status: "draft",
      source: "manual",
      ebay_listing_id: null,
      cost: null,
      updated_at: "2026-12-22T12:00:00.000Z",
    },
    {
      sku: "CHAR-BS2",
      title: "Pokemon Base Set 2 Charizard 4/130 Holo",
      price: 250,
      quantity: 1,
      status: "active",
      source: "ebay",
      ebay_listing_id: "998877665544",
      cost: 120,
      updated_at: "2026-12-21T12:00:00.000Z",
    },
  ];

  const orders = [
    {
      id: "ord-uuid-1",
      marketplace: "ebay",
      marketplace_order_id: "EB-1001",
      order_status: "paid",
      fulfillment_status: "not_started",
      total_price: 19.99,
      sold_at: "2026-12-23T15:00:00.000Z",
      created_at: "2026-12-23T15:00:00.000Z",
      tracking_number: null,
      carrier: null,
      shipped_at: null,
      notes: null,
      order_items: [{ sku: "HW-001", title: "Hot Wheels 67 Camaro Red", quantity: 1, unit_price: 14.99 }],
    },
    {
      id: "ord-uuid-2",
      marketplace: "shopify",
      marketplace_order_id: "SH-2002",
      order_status: "shipped",
      fulfillment_status: "fulfilled",
      total_price: 12.0,
      sold_at: "2026-12-22T11:00:00.000Z",
      created_at: "2026-12-22T11:00:00.000Z",
      tracking_number: "9400111899223344556677",
      carrier: "USPS",
      shipped_at: "2026-12-22T18:00:00.000Z",
      notes: "Packed well",
      order_items: [{ sku: "CARD-002", title: "1999 Pokemon Jungle Pikachu 60/64", quantity: 1, unit_price: 8.5 }],
    },
    {
      id: "ord-uuid-3",
      marketplace: "ebay",
      marketplace_order_id: "EB-1003",
      order_status: "paid",
      fulfillment_status: "not_started",
      total_price: 11.5,
      sold_at: "2026-12-23T16:30:00.000Z",
      created_at: "2026-12-23T16:30:00.000Z",
      tracking_number: null,
      carrier: null,
      shipped_at: null,
      order_items: [{ sku: "CARD-002", title: "1999 Pokemon Jungle Pikachu 60/64", quantity: 1, unit_price: 8.5 }],
    },
  ];

  const loungeItems = [
    {
      id: "intake-card-1",
      sku: "IN-CARD1",
      status: "approved",
      stage: "review",
      photos: ["https://example.test/p1.jpg"],
      draft: {
        title: "2023 Topps Chrome Shohei Ohtani #17",
        card: { player: "Shohei Ohtani", set: "Topps Chrome", cardNumber: "17", year: "2023" },
      },
      price: {
        grades: [
          {
            label: "Raw (ungraded)",
            sold: "https://www.ebay.com/sch/i.html?_nkw=2023+Topps+Chrome+Shohei+Ohtani+17&LH_Sold=1&LH_Complete=1",
            priceCharting: "https://www.pricecharting.com/search-products?type=prices&q=Shohei+Ohtani+17",
          },
        ],
      },
      ebayListing: { id: "776655443322", url: "https://www.ebay.com/itm/776655443322" },
    },
  ];

  const deps = {
    now: () => NOW_MS,
    listProducts: async () => products,
    listOrders: async () => orders,
    listLoungeItems: async () => loungeItems,
    getOrderById: async (id) => orders.find((o) => o.id === id || o.marketplace_order_id === id) || null,
    loadTrueProfit: async () => ({
      financeStatus: "ok",
      financeDetail: null,
      weeks: [{ start: "2026-12-21", end: "2026-12-28", orders: 2, revenue: 23.49, fees: 3.1, labelCost: 4.25, net: 11.64, incomplete: 0 }],
      sales: [{ key: "ebay|EB-1001", orderId: "EB-1001", site: "ebay", title: "Hot Wheels 67 Camaro Red", revenue: 14.99, net: 6.14, complete: true, missing: [] }],
      unsure: [{ id: "match-1", sku: "HW-001", orderId: "EB-1001", reasons: ["same day"], score: 0.82 }],
    }),
    decideSaleMatch: async (id, action) => {
      calls.matchDecisions.push({ id, action });
      return { status: action === "confirm" ? "confirmed" : "rejected" };
    },
    readBuyList: async () => [{ title: "1999 Pokemon Jungle Pikachu 60/64", buyPrice: 3.0 }],
    setItemCost: async (sku, cost) => {
      calls.costUpdates.push({ sku, cost });
      const item = products.find((p) => p.sku === sku);
      if (!item) return null;
      item.cost = cost;
      return { ...item };
    },
    getStockSyncStatus: async () => ({
      lastSync: {
        started_at: "2026-12-23T19:45:00.000Z",
        finished_at: "2026-12-23T19:46:00.000Z",
        status: "success",
        marketplace: "ebay",
        trigger_source: "scheduled",
        items_seen: 42,
        items_upserted: 3,
        items_created: 1,
        items_updated: 2,
        items_skipped: 39,
        errors: [],
        conflicts: [],
      },
      syncHistory: [
        {
          started_at: "2026-12-23T19:45:00.000Z",
          finished_at: "2026-12-23T19:46:00.000Z",
          status: "success",
          marketplace: "ebay",
          items_upserted: 3,
          items_created: 1,
          items_updated: 2,
        },
      ],
      marketplaceInventoryCounts: { ebay: 40, shopify: 12 },
      schedule: {
        state: "active",
        enabled: true,
        intervalMinutes: 15,
        autoSync: true,
        trial: { metered: false, exhausted: false },
        nextRunAt: "2026-12-23T20:00:00.000Z",
        sites: [{ id: "ebay", label: "eBay", supported: true, connected: true, lastRunAt: "2026-12-23T19:45:00.000Z", lastStatus: "success" }],
        notSupported: ["Poshmark"],
      },
      localReport: { at: "2026-12-23T19:46:00.000Z", ebayLive: 42, created: 1, updated: 2, setToZero: 0, skipped: 0 },
    }),
    runEbayStockSync: async (opts) => {
      calls.ebaySync.push(opts);
      return { itemsSeen: 42, syncResult: { created: 1, updated: 2, skipped: 39, errors: [], conflicts: [] } };
    },
    runShopifyStockSync: async (opts) => {
      calls.shopifySync.push(opts);
      return { itemsSeen: 12, created: 0, updated: 4, skipped: 0, errors: 0, empty: false };
    },
    runWhatnotStockSync: async (opts) => {
      calls.whatnotSync.push(opts);
      return { skipped: "disabled_by_default", itemsSeen: 0 };
    },
    previewOutboundStockSync: async (site, product) => {
      calls.outboundPreview.push({ site, sku: product.sku });
      return { dryRun: true, site, sku: product.sku };
    },
    listStockAlerts: async () => ({
      unreadCount: 1,
      alerts: [{ id: "11111111-1111-4111-8111-111111111111", sku: "CARD-002", quantity: 1, threshold: 2, status: "open", is_read: false }],
    }),
    updateStockAlert: async (input) => {
      calls.alertUpdates.push(input);
      return { updated: true };
    },
    getStockAlertSettings: async () => ({
      settings: { threshold: 2, email_enabled: false },
      emailAvailable: false,
    }),
    updateStockAlertSettings: async (input) => {
      calls.alertSettingsUpdates.push(input);
      return { settings: input, emailAvailable: false };
    },
    getRepricingSnapshot: async () => ({
      date: "2026-12-23",
      marginPct: 25,
      items: [
        {
          id: "rp-1",
          state: "pending",
          kind: "price",
          sku: "HW-001",
          title: "Hot Wheels 67 Camaro Red",
          platform: "ebay",
          listingId: "112233445566",
          from: 14.99,
          to: 13.49,
          floor: 9.5,
          marginPct: 25,
          soldCount: 6,
          soldMedian: 13.5,
          estimatedProfit: 5.1,
          reason: "Slow stock 4% trim based on 6 sold comps.",
        },
        {
          id: "rp-blocked",
          state: "pending",
          kind: "price",
          sku: "CHAR-BS2",
          title: "Pokemon Base Set 2 Charizard 4/130 Holo",
          platform: "ebay",
          listingId: "998877665544",
          from: 250,
          to: 235,
          floor: 180,
          marginPct: 25,
          reason: "Should be filtered out by listingGuards.",
        },
      ],
    }),
    configureRepricingMargin: async (marginPct) => {
      calls.marginConfigs.push(marginPct);
    },
    declineRepricingSuggestion: async (id) => {
      calls.repricingDeclines.push(id);
      return { state: "declined" };
    },
    getShippingPlanSnapshot: async () => ({
      snapshot: {
        date: "2026-12-23",
        items: [
          {
            id: "sp-buyable",
            state: "pending",
            marketplace: "ebay",
            marketplaceOrderId: "EB-1001",
            carrier: "USPS",
            rateService: "Ground Advantage",
            rateId: "rate_12345",
            rateDays: 3,
            labelCost: 4.35,
            buyerPaidShipping: 5.0,
            saving: 0.65,
            estimated: false,
          },
          {
            id: "sp-estimate",
            state: "pending",
            marketplace: "ebay",
            marketplaceOrderId: "EB-1003",
            carrier: "USPS",
            labelCost: 4.9,
            estimated: true,
          },
        ],
      },
      dailyLabelCap: 20,
      spentToday: 8.5,
    }),
    declineShippingPlan: async (id) => {
      calls.shippingDeclines.push(id);
      return { state: "declined" };
    },
    getWeeklyMission: async () => ({
      mission: { weekStart: "2026-12-21", title: "List 10 Hot Wheels", tasks: [{ title: "Draft 10 cars", justification: "Strong 7d sell-through", realNumber: 4, sampleSize: 4, enoughData: false }] },
      record: { status: "pending" },
    }),
    approveWeeklyMission: async () => {
      calls.missionApproves += 1;
      return {
        mission: { weekStart: "2026-12-21", title: "List 10 Hot Wheels" },
        record: { status: "approved" },
        boardSynced: true,
        drafts: { created: 2 },
        message: "Approved and drafted 2 items locally.",
      };
    },
    declineWeeklyMission: async () => {
      calls.missionDeclines += 1;
      return {
        mission: { weekStart: "2026-12-21", title: "List 10 Hot Wheels" },
        record: { status: "declined" },
        message: "Declined this week's mission.",
      };
    },
    ...overrides,
  };

  return { deps, calls, products, orders };
}

test("orders_list filters orders, counts per site/unshipped, and inspects one order", async () => {
  const { deps } = makeFakeDeps();
  const all = await tools.runTool("orders_list", { days: 30 }, deps);
  assert.equal(all.result.totalMatched, 3);
  assert.equal(all.result.paidOrders, 3);
  assert.equal(all.result.unshippedCount, 2);
  assert.equal(all.result.byMarketplace.ebay.orders, 2);
  assert.equal(all.result.byMarketplace.shopify.orders, 1);

  const unshipped = await tools.runTool("orders_list", { status: "unshipped" }, deps);
  assert.equal(unshipped.result.totalMatched, 2);
  assert.ok(unshipped.result.orders.every((o) => o.waitsToShip));

  const one = await tools.runTool("orders_list", { orderId: "EB-1001" }, deps);
  assert.equal(one.result.order.marketplaceOrderId, "EB-1001");
  assert.equal(checkedLabel("orders_list", {}, all.result), "your orders and sales");
  assert.match(plainData("orders_list", all.result), /3 paid orders/);
});

test("propose_order_update validates fields and prepares ONE Confirm card without mutating", async () => {
  const { deps } = makeFakeDeps();
  const bad = await tools.runTool("propose_order_update", { orderId: "EB-1001", orderStatus: "teleported" }, deps);
  assert.match(bad.result.error, /Unsupported order status/);
  assert.equal(bad.action, undefined);

  const ok = await tools.runTool(
    "propose_order_update",
    { orderId: "EB-1001", orderStatus: "shipped", trackingNumber: "9400111899223344556699", carrier: "USPS" },
    deps,
  );
  assert.equal(ok.result.ok, true);
  assert.equal(ok.action.type, "order_update");
  assert.equal(ok.action.orderId, "ord-uuid-1");
  assert.equal(ok.action.changes.order_status, "shipped");
  assert.equal(ok.action.changes.tracking_number, "9400111899223344556699");
});

test("sales_profit_summary and set_item_cost read true profit, decide unsure matches, and save real costs", async () => {
  const { deps, calls } = makeFakeDeps();

  const summary = await tools.runTool("sales_profit_summary", { action: "summary" }, deps);
  assert.equal(summary.result.ok, true);
  assert.equal(summary.result.financeStatus, "ok");
  assert.equal(summary.result.weeks.length, 1);
  assert.equal(summary.result.unsure.length, 1);

  const missing = await tools.runTool("sales_profit_summary", { action: "missing_costs" }, deps);
  assert.equal(missing.result.count, 1);
  assert.equal(missing.result.items[0].sku, "CARD-002");

  const confirmMatch = await tools.runTool("sales_profit_summary", { action: "confirm_match", id: "match-1" }, deps);
  assert.equal(confirmMatch.result.ok, true);
  assert.deepEqual(calls.matchDecisions, [{ id: "match-1", action: "confirm" }]);

  const refusedGuess = await tools.runTool("set_item_cost", { sku: "CARD-002", cost: 3.0, costSource: "comp" }, deps);
  assert.match(refusedGuess.result.error, /real cost/);
  assert.equal(calls.costUpdates.length, 0);

  const saved = await tools.runTool("set_item_cost", { sku: "CARD-002", cost: 3.25 }, deps);
  assert.equal(saved.result.ok, true);
  assert.equal(saved.result.cost, 3.25);
  assert.deepEqual(calls.costUpdates, [{ sku: "CARD-002", cost: 3.25 }]);
});

test("stock_counts_and_sync_status reports counts by stage/site, last sync, schedule, and sync proof", async () => {
  const { deps } = makeFakeDeps();
  const out = await tools.runTool("stock_counts_and_sync_status", {}, deps);
  assert.equal(out.result.ok, true);
  assert.equal(out.result.counts.totalItems, 3);
  assert.equal(out.result.counts.totalUnits, 5);
  assert.equal(out.result.counts.linkedToEbay, 2);
  assert.deepEqual(out.result.marketplaceInventoryCounts, { ebay: 40, shopify: 12 });
  assert.equal(out.result.lastSync.status, "success");
  assert.equal(out.result.lastSync.minutesSinceSync, 15);
  assert.equal(out.result.schedule.state, "active");
  assert.match(out.result.schedule.text.headline, /every 15 minutes/);
  assert.match(out.result.localSyncReportLine, /1 created, 2 updated/);
  assert.equal(checkedLabel("stock_counts_and_sync_status", {}, out.result), "your stock counts and sync status");
  assert.match(plainData("stock_counts_and_sync_status", out.result), /3 items, 5 units/);
});

test("run_stock_sync runs inbound eBay/Shopify/all syncs and supports dryRun", async () => {
  const { deps, calls } = makeFakeDeps();

  const dry = await tools.runTool("run_stock_sync", { site: "ebay", dryRun: true }, deps);
  assert.equal(dry.result.ok, true);
  assert.equal(dry.result.dryRun, true);
  assert.match(dry.result.message, /nothing written/);

  const all = await tools.runTool("run_stock_sync", { site: "all" }, deps);
  assert.equal(all.result.ok, true);
  assert.equal(all.result.results.ebay.created, 1);
  assert.equal(all.result.results.shopify.updated, 4);
  assert.equal(calls.ebaySync.length, 2);
  assert.equal(calls.shopifySync.length, 1);
  assert.equal(calls.whatnotSync.length, 1);
});

test("propose_outbound_stock_sync previews dryRun, gates live push behind Confirm card, and blocks Charizard 4/130", async () => {
  const { deps, calls } = makeFakeDeps();

  const blocked = await tools.runTool("propose_outbound_stock_sync", { site: "facebook", sku: "CHAR-BS2" }, deps);
  assert.match(blocked.result.error, /can't be listed or posted/);
  assert.equal(blocked.action, undefined);

  const preview = await tools.runTool("propose_outbound_stock_sync", { site: "shopify", sku: "HW-001", dryRun: true }, deps);
  assert.equal(preview.result.ok, true);
  assert.equal(preview.result.dryRun, true);
  assert.equal(preview.action, undefined);
  assert.deepEqual(calls.outboundPreview, [{ site: "shopify", sku: "HW-001" }]);

  const liveProposal = await tools.runTool("propose_outbound_stock_sync", { site: "instagram", sku: "HW-001" }, deps);
  assert.equal(liveProposal.result.ok, true);
  assert.equal(liveProposal.action.type, "outbound_stock_sync");
  assert.equal(liveProposal.action.site, "instagram");
  assert.equal(liveProposal.action.sku, "HW-001");
});

test("stock_alerts reads/updates alerts and threshold settings", async () => {
  const { deps, calls } = makeFakeDeps();
  const list = await tools.runTool("stock_alerts", { action: "list" }, deps);
  assert.equal(list.result.unreadCount, 1);

  const mark = await tools.runTool("stock_alerts", { action: "mark_all_read" }, deps);
  assert.equal(mark.result.ok, true);
  assert.deepEqual(calls.alertUpdates, [{ action: "mark_all_read", id: undefined }]);

  const badThresh = await tools.runTool("stock_alerts", { action: "update_settings", threshold: -1 }, deps);
  assert.ok(badThresh.result.error);

  const saved = await tools.runTool("stock_alerts", { action: "update_settings", threshold: 3, emailEnabled: false }, deps);
  assert.equal(saved.result.ok, true);
  assert.deepEqual(calls.alertSettingsUpdates, [{ threshold: 3, email_enabled: false }]);
});

test("repricing_suggestions is strictly SUGGEST ONLY, filters blocked Charizard, and refuses any apply/approve", async () => {
  const { deps, calls } = makeFakeDeps();

  const list = await tools.runTool("repricing_suggestions", {}, deps);
  assert.equal(list.result.ok, true);
  assert.equal(list.result.marginPct, 25);
  assert.equal(list.result.blockedFiltered, 1);
  assert.equal(list.result.suggestions.length, 1);
  assert.equal(list.result.suggestions[0].sku, "HW-001");
  assert.equal(list.result.suggestions[0].suggestedPrice, 13.49);
  assert.equal(list.action, undefined, "repricing_suggestions must never emit a price-change Confirm card by itself");
  assert.match(list.result.suggestOnlyPolicy, /never sets a price/i);

  for (const forbidden of ["approve", "apply", "accept", "set_price", "auto"]) {
    const refused = await tools.runTool("repricing_suggestions", { action: forbidden, id: "rp-1" }, deps);
    assert.match(refused.result.error, /suggestions only/i, `Action "${forbidden}" must be refused`);
    assert.equal(refused.action, undefined);
  }

  // propose_price also refuses non-owner repricing/comp price sources and blocks Charizard 4/130
  const refusedPropose = await tools.runTool("propose_price", { sku: "HW-001", price: 13.49, priceSource: "repricing" }, deps);
  assert.match(refusedPropose.result.error, /suggestions only/i);
  assert.equal(refusedPropose.action, undefined);

  const blockedPropose = await tools.runTool("propose_price", { sku: "CHAR-BS2", price: 200 }, deps);
  assert.match(blockedPropose.result.error, /can't be listed or posted/);
  assert.equal(blockedPropose.action, undefined);

  // Joshua giving his own explicit number through propose_price works and produces a Confirm card
  const ownerPropose = await tools.runTool("propose_price", { sku: "HW-001", price: 13.0 }, deps);
  assert.equal(ownerPropose.action.type, "set_price");
  assert.equal(ownerPropose.action.to, 13);

  // Declining a suggestion & configuring margin floor are allowed (neither changes any price)
  const declined = await tools.runTool("repricing_suggestions", { action: "decline", id: "rp-1" }, deps);
  assert.equal(declined.result.state, "declined");
  assert.deepEqual(calls.repricingDeclines, ["rp-1"]);

  const configured = await tools.runTool("repricing_suggestions", { action: "configure_margin", marginPct: 30 }, deps);
  assert.equal(configured.result.ok, true);
  assert.deepEqual(calls.marginConfigs, [30]);
});

test("shipping_plan and propose_shipping_label report plans/missing parcels/risk and gate buying behind Confirm card & cap", async () => {
  const { deps, calls } = makeFakeDeps();

  const summary = await tools.runTool("shipping_plan", {}, deps);
  assert.equal(summary.result.ok, true);
  assert.equal(summary.result.unshippedOrderCount, 2);
  assert.equal(summary.result.pendingBuyableCount, 1);
  assert.equal(summary.result.pendingEstimatedCount, 1);
  assert.equal(summary.result.dailyLabelCap, 20);
  assert.equal(summary.result.spentToday, 8.5);
  assert.equal(summary.result.remainingCap, 11.5);
  assert.equal(summary.result.missingParcels.length, 1);
  assert.equal(summary.result.missingParcels[0].orderId, "EB-1003");
  assert.match(summary.result.missingParcels[0].reason, /set parcel CARD-002/);
  assert.equal(summary.action, undefined);

  const risk = await tools.runTool("shipping_plan", { action: "risk", weightLb: 0.5, category: "trading cards", fragile: false }, deps);
  assert.equal(risk.result.ok, true);
  assert.equal(risk.result.shipping.profile, "collectible_protected");

  // Estimate-only plan is refused for label purchase
  const refusedEstimate = await tools.runTool("propose_shipping_label", { planId: "sp-estimate" }, deps);
  assert.match(refusedEstimate.result.error, /estimate/i);
  assert.equal(refusedEstimate.action, undefined);

  // Buyable plan prepares ONE Confirm card (shipping_decision approve)
  const proposal = await tools.runTool("propose_shipping_label", { planId: "sp-buyable" }, deps);
  assert.equal(proposal.result.ok, true);
  assert.equal(proposal.action.type, "shipping_decision");
  assert.equal(proposal.action.id, "sp-buyable");
  assert.equal(proposal.action.decision, "approve");

  // Over daily label cap is refused before Confirm card
  const cappedDeps = makeFakeDeps({
    getShippingPlanSnapshot: async () => ({
      snapshot: {
        date: "2026-12-23",
        items: [{ id: "sp-big", state: "pending", marketplaceOrderId: "EB-999", carrier: "UPS", rateId: "r_1", labelCost: 15, estimated: false }],
      },
      dailyLabelCap: 20,
      spentToday: 10,
    }),
  }).deps;
  const overCap = await tools.runTool("propose_shipping_label", { planId: "sp-big" }, cappedDeps);
  assert.match(overCap.result.error, /daily label cap/i);
  assert.equal(overCap.action, undefined);

  // Decline works cleanly without buying
  const declined = await tools.runTool("shipping_plan", { action: "decline", planId: "sp-buyable" }, deps);
  assert.equal(declined.result.state, "declined");
  assert.deepEqual(calls.shippingDeclines, ["sp-buyable"]);
});

test("ebay_sold_link builds read-only LH_Sold=1&LH_Complete=1 links for query, stock SKU, Lounge draft, and card grades", async () => {
  const { deps } = makeFakeDeps();

  const byQuery = await tools.runTool("ebay_sold_link", { query: "Hot Wheels 67 Camaro Red" }, deps);
  assert.equal(byQuery.result.ok, true);
  assert.equal(
    byQuery.result.soldUrl,
    "https://www.ebay.com/sch/i.html?_nkw=Hot%20Wheels%2067%20Camaro%20Red&LH_Sold=1&LH_Complete=1",
  );
  assert.equal(byQuery.action, undefined);

  const bySku = await tools.runTool("ebay_sold_link", { sku: "HW-001" }, deps);
  assert.equal(bySku.result.source, "stock");
  assert.equal(bySku.result.liveEbayUrl, "https://www.ebay.com/itm/112233445566");
  assert.match(bySku.result.soldUrl, /LH_Sold=1&LH_Complete=1/);

  const byLounge = await tools.runTool("ebay_sold_link", { intakeId: "intake-card-1" }, deps);
  assert.equal(byLounge.result.source, "lounge");
  assert.equal(byLounge.result.liveEbayUrl, "https://www.ebay.com/itm/776655443322");
  assert.equal(byLounge.result.gradeLinks.length, 1);

  const byCard = await tools.runTool(
    "ebay_sold_link",
    { card: { year: "1999", set: "Pokemon Jungle", player: "Pikachu", cardNumber: "60/64" } },
    deps,
  );
  assert.equal(byCard.result.ok, true);
  assert.equal(byCard.result.gradeLinks.length, 4);
  assert.ok(byCard.result.gradeLinks.every((g) => g.soldUrl.includes("LH_Sold=1&LH_Complete=1")));
  assert.match(plainData("ebay_sold_link", byQuery.result), /LH_Sold=1&LH_Complete=1/);
});

test("weekly_mission supports read, approve (drafts only), and decline from chat", async () => {
  const { deps, calls } = makeFakeDeps();
  const read = await tools.runTool("weekly_mission", {}, deps);
  assert.equal(read.result.status, "pending");

  const approved = await tools.runTool("weekly_mission", { action: "approve" }, deps);
  assert.equal(approved.result.ok, true);
  assert.equal(approved.result.status, "approved");
  assert.equal(calls.missionApproves, 1);

  const declined = await tools.runTool("weekly_mission", { action: "decline" }, deps);
  assert.equal(declined.result.ok, true);
  assert.equal(declined.result.status, "declined");
  assert.equal(calls.missionDeclines, 1);
});

test("confirm.ts outbound_stock_sync enforces Base Set 2 Charizard 4/130 block and calls exact syncToFacebook helper", async (t) => {
  makeTempEnv(t);
  const origRequireSession = auth.requireSession;
  const origRequireOwner = auth.requireOwnerSession;
  const origGetStockItem = supabaseInventory.getStockItem;
  const origSyncToFacebook = supabaseInventory.syncToFacebook;

  const fbCalls = [];
  const fakeItems = {
    "HW-001": { sku: "HW-001", title: "Hot Wheels 67 Camaro Red", price: 14.99, quantity: 2, status: "active" },
    "CHAR-BS2": { sku: "CHAR-BS2", title: "Pokemon Base Set 2 Charizard 4/130 Holo", price: 250, quantity: 1, status: "active" },
  };

  auth.requireSession = async () => ({ tenantId: "tenant-1", userId: "user-1", role: "owner", email: "owner@example.test" });
  auth.requireOwnerSession = async () => ({ tenantId: "tenant-1", userId: "user-1", role: "owner", email: "owner@example.test" });
  supabaseInventory.getStockItem = async (_tenantId, sku) => fakeItems[sku] || null;
  supabaseInventory.syncToFacebook = async (product, opts, tenantId) => {
    fbCalls.push({ sku: product.sku, opts, tenantId });
    return { listingId: "fb-999", url: "https://facebook.test/item/999" };
  };

  t.after(() => {
    auth.requireSession = origRequireSession;
    auth.requireOwnerSession = origRequireOwner;
    supabaseInventory.getStockItem = origGetStockItem;
    supabaseInventory.syncToFacebook = origSyncToFacebook;
  });

  const confirmMod = loadTsModule("pages/api/buddy/confirm.ts");
  const callConfirm = async (body) => {
    let statusCode = 200;
    let payload = null;
    const req = { method: "POST", headers: {}, body };
    const res = {
      statusCode: 200,
      setHeader() {},
      status(code) {
        statusCode = code;
        this.statusCode = code;
        return this;
      },
      json(data) {
        payload = data;
        return this;
      },
    };
    await confirmMod.default(req, res);
    return { statusCode, payload };
  };

  // Blocked Charizard 4/130 must return 403 and never call syncToFacebook
  const blocked = await callConfirm({
    action: { type: "outbound_stock_sync", site: "facebook", sku: "CHAR-BS2", title: "Charizard" },
  });
  assert.equal(blocked.statusCode, 403);
  assert.equal(fbCalls.length, 0);

  // Phone commandMode must block live outbound_stock_sync
  const phoneBlocked = await callConfirm({
    commandMode: true,
    action: { type: "outbound_stock_sync", site: "facebook", sku: "HW-001", title: "Camaro" },
  });
  assert.equal(phoneBlocked.statusCode, 403);
  assert.equal(fbCalls.length, 0);

  // Confirmed owner call invokes syncToFacebook with dryRun:false and LIVE_CONFIRM
  const allowed = await callConfirm({
    action: { type: "outbound_stock_sync", site: "facebook", sku: "HW-001", title: "Camaro" },
  });
  assert.equal(allowed.statusCode, 200);
  assert.equal(allowed.payload.ok, true);
  assert.equal(fbCalls.length, 1);
  assert.equal(fbCalls[0].sku, "HW-001");
  assert.equal(fbCalls[0].opts.dryRun, false);
  assert.ok(fbCalls[0].opts.confirm);
});

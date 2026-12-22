#!/usr/bin/env node
// Quantity sync: one unit count per SKU, shared by eBay and the BossListers database (which
// feeds the storefront). A sale anywhere lowers the count everywhere.
//
//   node scripts/inventory-count-sync.js                 preview only, changes nothing
//   node scripts/inventory-count-sync.js --sku ebay-123   preview one item
//   node scripts/inventory-count-sync.js --live --sku ebay-123 --confirm SYNC_ONE_ITEM
//   node scripts/inventory-count-sync.js --auto --confirm SYNC_ALL_SAFE   unattended run (scheduled)
//
// Automatic mode only changes the BossListers count, and only where eBay is the proof: a sold
// or ended listing goes to 0, a changed eBay quantity is copied. It never writes to a selling
// site. Anything else is held and reported. Each run adds one line to logs/inventory-sync.log.
// It also saves listings that are new on eBay (lib/ebayNewListings.js), so nobody has to import them.
//
// Whatnot (automatic mode, when WHATNOT_API_TOKEN is set), quantities only:
//   - a new Whatnot order for an eBay-synced item lowers that eBay listing (config
//     whatnotSalesLowerEbay), and the count step below then lowers the database to match.
//     Handled order ids live in data/whatnot-orders-state.json, so no order counts twice.
//   - every product in data/whatnot-sync-state.json is lowered on Whatnot to the eBay quantity
//     (0 when the eBay listing sold or ended). Never raised, unless the item is "released": true.
//   Each Whatnot change adds its own line to logs/inventory-sync.log. A Whatnot error is logged and
//   the eBay sync carries on.
//
//   Etsy and TikTok Shop (automatic mode, when their credentials are set), the same two legs:
//     - a paid Etsy receipt / paid TikTok order for a tracked SKU lowers the one stock count
//       (config etsySalesLowerStock / tiktokSalesLowerStock), so every other site drops on the
//       next run. Handled ids live in data/etsy-orders-state.json and data/tiktok-orders-state.json.
//     - listings recorded in products.listing_config.platforms when a group/variation was posted
//       get the count pushed back (Etsy: read → adjust → PUT; TikTok: INCREMENTAL deltas).
//
//   Shopify is left out: Josh stopped using it on 2026-11-11. --with-shopify turns that leg back on.
//
// Live mode works on ONE named SKU at a time and needs migration 0022 applied
// (set_inventory_count). It refuses to run if the plan is blocked. It never ends an eBay
// listing by itself: when eBay must go to zero it says so and leaves that to Josh.
const { loadEnvConfig } = require("@next/env");
const { XMLParser } = require("fast-xml-parser");
const fs = require("fs");
const path = require("path");
const { planCounts, classifyEbayItem, autoSteps, groupModesFor } = require("../lib/inventoryCountPlan");
const { planNewListings, newListingsStep } = require("../lib/ebayNewListings");
const { ordersStep } = require("../lib/ebayOrderSync");
const { feesStep } = require("../lib/ebayFinances");
const { EtsyConnector, TikTokShopConnector } = require("../lib/channels/apiConnectors");
const { summarizeSyncRun, formatSyncReportLine } = require("../lib/buddy/syncProof");

const CONFIRM_WORD = "SYNC_ONE_ITEM";
const AUTO_CONFIRM_WORD = "SYNC_ALL_SAFE";
const LOG_FILE = path.join(process.cwd(), "logs", "inventory-sync.log");
const SHOPIFY_API = "2024-10";

function parseArgs(argv) {
  const get = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
  return { live: argv.includes("--live"), auto: argv.includes("--auto"), confirm: get("--confirm"), sku: get("--sku") || null, shopify: argv.includes("--with-shopify"), acceptGone: get("--accept-gone") != null ? Number(get("--accept-gone")) : null };
}

async function readEbay(tenantId) {
  const { EbayInventoryFetcher } = require("../lib/ebayInventoryFetcher");
  const fetcher = new EbayInventoryFetcher();
  const listings = await fetcher.fetchAllListings(tenantId, {});
  const map = new Map();
  // Group listings: listing id -> (choice SKU -> units still available), so each item in a
  // group listing counts on its own instead of from the listing's total.
  const variations = new Map();
  for (const l of listings) {
    if (!l.ebayListingId) continue;
    map.set(String(l.ebayListingId), Number(l.quantity));
    if (Array.isArray(l.variations) && l.variations.length) {
      const bySku = new Map();
      for (const v of l.variations) if (v && v.sku != null) bySku.set(String(v.sku), Math.max(0, Number(v.quantity) || 0));
      variations.set(String(l.ebayListingId), bySku);
    }
  }
  return { map, variations, fetcher, listings };
}

async function readShopify() {
  const { ShopifyConnector } = require("../lib/channels/apiConnectors");
  const connector = new ShopifyConnector();
  const token = await connector._getValidAdminToken();
  const origin = ShopifyConnector.normalizeStoreOrigin(process.env.SHOPIFY_STORE_URL);
  const gql = async (query, variables) => {
    const res = await fetch(`${origin}/admin/api/${SHOPIFY_API}/graphql.json`, {
      method: "POST",
      headers: { "X-Shopify-Access-Token": token, "Content-Type": "application/json" },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(30_000),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || json.errors) throw new Error(`Shopify GraphQL failed (HTTP ${res.status}): ${JSON.stringify(json.errors || {}).slice(0, 200)}`);
    return json.data;
  };
  const map = new Map();
  let after = null;
  do {
    const data = await gql(
      `query($a:String){ products(first:100, after:$a){ pageInfo{hasNextPage endCursor}
         nodes{ status totalInventory variants(first:1){ nodes{ sku inventoryItem{ id } } } } } }`,
      { a: after },
    );
    for (const p of data.products.nodes) {
      const v = p.variants.nodes[0];
      if (v && v.sku) map.set(v.sku, { qty: p.totalInventory, status: p.status, inventoryItemId: v.inventoryItem.id });
    }
    after = data.products.pageInfo.hasNextPage ? data.products.pageInfo.endCursor : null;
  } while (after);
  return { map, gql };
}

/**
 * Sets a product's total Shopify stock. Stock can sit at more than one location, so this reads
 * every location's level, puts the whole count at the location holding the most, and zeroes the
 * rest. Each write is compare-and-set against the level just read, so a sale in between is
 * refused (COMPARE_QUANTITY_STALE) instead of overwritten.
 */
async function setShopify(gql, inventoryItemId, quantity) {
  const data = await gql(
    `query($id:ID!){ inventoryItem(id:$id){ inventoryLevels(first:20){ nodes{ location{ id name } quantities(names:["available"]){ quantity } } } } }`,
    { id: inventoryItemId },
  );
  const levels = data.inventoryItem.inventoryLevels.nodes.map((n) => ({ locationId: n.location.id, name: n.location.name, have: n.quantities[0].quantity }));
  if (!levels.length) throw new Error("Shopify has no stock location for this item");
  const main = levels.reduce((best, l) => (l.have > best.have ? l : best), levels[0]);
  const quantities = levels
    .map((l) => ({ inventoryItemId, locationId: l.locationId, quantity: l === main ? quantity : 0, compareQuantity: l.have }))
    .filter((q) => q.quantity !== q.compareQuantity);
  if (!quantities.length) return { changed: [] };
  const out = await gql(
    `mutation($input: InventorySetQuantitiesInput!){ inventorySetQuantities(input:$input){ userErrors{ code message } } }`,
    { input: { name: "available", reason: "correction", quantities } },
  );
  const errors = out.inventorySetQuantities.userErrors;
  if (errors.length) throw new Error(`Shopify refused the count: ${errors.map((e) => e.code || e.message).join(", ")}`);
  return { changed: quantities.map((q) => ({ location: levels.find((l) => l.locationId === q.locationId).name, from: q.compareQuantity, to: q.quantity })) };
}

// variationSku (a group listing's choice) targets just that variation; without one the revise
// applies to the whole listing, exactly as before.
async function setEbay(fetcher, tenantId, itemId, quantity, variationSku) {
  const token = await fetcher.connector._getAccessToken(tenantId);
  const skuXml = variationSku
    ? `<SKU>${String(variationSku).replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" }[c]))}</SKU>`
    : "";
  const body =
    `<?xml version="1.0" encoding="utf-8"?><ReviseInventoryStatusRequest xmlns="urn:ebay:apis:eBLBaseComponents">` +
    `<InventoryStatus><ItemID>${Number(itemId)}</ItemID>${skuXml}<Quantity>${Number(quantity)}</Quantity></InventoryStatus></ReviseInventoryStatusRequest>`;
  const res = await fetch(fetcher.tradingApiUrl, {
    method: "POST",
    headers: { "Content-Type": "text/xml", "X-EBAY-API-SITEID": "0", "X-EBAY-API-COMPATIBILITY-LEVEL": "1155", "X-EBAY-API-CALL-NAME": "ReviseInventoryStatus", "X-EBAY-API-IAF-TOKEN": token },
    body,
    signal: AbortSignal.timeout(30_000),
  });
  const parsed = new XMLParser().parse(await res.text()).ReviseInventoryStatusResponse;
  if (!res.ok || !parsed || parsed.Ack === "Failure") throw new Error(`eBay refused the count (HTTP ${res.status}): ${JSON.stringify(parsed && parsed.Errors).slice(0, 200)}`);
}

/** Ends one fixed-price eBay listing because its last unit sold somewhere else. */
async function endEbay(fetcher, tenantId, itemId) {
  const token = await fetcher.connector._getAccessToken(tenantId);
  const body =
    `<?xml version="1.0" encoding="utf-8"?><EndFixedPriceItemRequest xmlns="urn:ebay:apis:eBLBaseComponents">` +
    `<ItemID>${Number(itemId)}</ItemID><EndingReason>NotAvailable</EndingReason></EndFixedPriceItemRequest>`;
  const res = await fetch(fetcher.tradingApiUrl, {
    method: "POST",
    headers: { "Content-Type": "text/xml", "X-EBAY-API-SITEID": "0", "X-EBAY-API-COMPATIBILITY-LEVEL": "1155", "X-EBAY-API-CALL-NAME": "EndFixedPriceItem", "X-EBAY-API-IAF-TOKEN": token },
    body,
    signal: AbortSignal.timeout(30_000),
  });
  const parsed = new XMLParser().parse(await res.text()).EndFixedPriceItemResponse;
  if (!res.ok || !parsed || parsed.Ack === "Failure") throw new Error(`eBay refused to end the listing (HTTP ${res.status}): ${JSON.stringify(parsed && parsed.Errors).slice(0, 200)}`);
}

/** Asks eBay about one listing that is missing from the active list: sold, ended, active or unknown. Read-only. */
async function whyGone(fetcher, tenantId, itemId) {
  const token = await fetcher.connector._getAccessToken(tenantId);
  const res = await fetch(fetcher.tradingApiUrl, {
    method: "POST",
    headers: { "Content-Type": "text/xml", "X-EBAY-API-SITEID": "0", "X-EBAY-API-COMPATIBILITY-LEVEL": "1155", "X-EBAY-API-CALL-NAME": "GetItem", "X-EBAY-API-IAF-TOKEN": token },
    body: `<?xml version="1.0" encoding="utf-8"?><GetItemRequest xmlns="urn:ebay:apis:eBLBaseComponents"><ItemID>${Number(itemId)}</ItemID></GetItemRequest>`,
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) return "unknown";
  const response = new XMLParser().parse(await res.text()).GetItemResponse;
  return classifyEbayItem(response && [].concat(response.Item || [])[0]);
}

function printPlan(plan, onlySku) {
  const s = plan.summary;
  console.log(`counted ${s.counted} | to change ${s.changed} | gone from eBay ${s.gone} | oversold ${s.oversold} | errors ${s.errors} | left out ${plan.skipped.length}`);
  if (plan.blocked) console.log(`BLOCKED: ${plan.blocked}`);
  for (const i of plan.items) {
    if (onlySku ? i.sku !== onlySku : !i.actions.length && !i.error) continue;
    const acts = i.actions.map((a) => (a.manual ? `${a.channel}: ${a.manual}` : `${a.channel} -> ${a.set}`)).join("; ") || "no change";
    console.log(`  ${i.sku.padEnd(20)} count ${i.dbQty} -> ${i.newQty} | ${i.error || acts}${i.notes.length ? " | " + i.notes.join("; ") : ""}`);
  }
}

async function main() {
  loadEnvConfig(process.cwd());
  const args = parseArgs(process.argv.slice(2));
  const tenantId = process.env.PLATFORM_OWNER_TENANT_ID;
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!tenantId || !url || !key) throw new Error("Need PLATFORM_OWNER_TENANT_ID, SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in .env.local");
  if (args.auto && args.live) throw new Error("Use --auto or --live, not both. Nothing was changed.");
  if (args.auto && args.confirm !== AUTO_CONFIRM_WORD) throw new Error(`Automatic mode needs --confirm ${AUTO_CONFIRM_WORD}. Nothing was changed.`);
  if (args.live && (args.confirm !== CONFIRM_WORD || !args.sku)) throw new Error(`Live mode needs --sku <one SKU> and --confirm ${CONFIRM_WORD}. Nothing was changed.`);

  const rest = async (path, opts = {}) => {
    const res = await fetch(`${url}/rest/v1/${path}`, { ...opts, headers: { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json", ...(opts.headers || {}) } });
    const text = await res.text();
    if (!res.ok) throw new Error(`Supabase ${opts.method || "GET"} ${path.split("?")[0]} failed (${res.status}) ${text.slice(0, 160)}`);
    return text ? JSON.parse(text) : null;
  };

  const log = console.log;
  console.log = () => {}; // the fetchers are chatty; keep the report readable
  let products, listings, ebay, shopify;
  try {
    products = await rest(`products?select=id,sku,title,quantity,status,ebay_listing_id,last_ebay_quantity&tenant_id=eq.${tenantId}&limit=5000`);
    listings = await rest(`marketplace_listings?select=id,product_id,listed_quantity&marketplace=eq.shopify&tenant_id=eq.${tenantId}&limit=5000`);
    ebay = await readEbay(tenantId);
    shopify = args.shopify ? await readShopify() : { map: new Map(), gql: null }; // default: eBay and the database only
  } finally {
    console.log = log;
  }
  const listingByProduct = new Map(listings.map((r) => [r.product_id, r]));
  const rows = products.map((p) => ({ ...p, shopify_baseline: listingByProduct.get(p.id)?.listed_quantity ?? null }));
  const config = require("../config/inventory-sync.json");
  // Which products sit in a group listing, and how each counts: "choices" follows its own
  // variation on eBay, "lot" follows the shared lot count.
  const groupModes = groupModesFor(products, ebay.variations);
  // Whatnot sales first: they lower eBay (and the eBay map), so the plan below lowers the database.
  // Etsy/TikTok sales lower the one count the same way (config flags etsySalesLowerStock /
  // tiktokSalesLowerStock), before the plan, so every other site drops on this run.
  const whatnot = args.auto ? await whatnotSalesStep({ ebay, tenantId, products, config, rest, groupModes }) : null;
  const etsySales = args.auto ? await etsySalesStep({ tenantId, products, config, rest }) : null;
  const tiktokSales = args.auto ? await tiktokSalesStep({ tenantId, products, config, rest }) : null;
  const plan = planCounts({ products: rows, ebay: ebay.map, shopify: shopify.map, digitalSkus: config.digitalSkus || [], acceptGone: args.acceptGone, groupVariations: ebay.variations });

  console.log(`eBay live listings: ${ebay.map.size} | Shopify products: ${shopify.map.size} | database products: ${products.length}`);
  printPlan(plan, args.sku);
  if (args.auto) {
    const result = await runAuto({ plan, ebay, tenantId, rest, ebayWrites: config.ebayWritesEnabled === true });
    if (whatnot) {
      result.whatnot = await whatnotQuantityStep({ whatnot, ebay, tenantId, blocked: plan.blocked, products, groupModes });
      const created = await whatnotCreateStep({ whatnot, ebay, tenantId, blocked: plan.blocked, config });
      result.whatnot = {
        ...result.whatnot,
        ebayLive: created.ebayLive,
        alreadyOnWhatnot: created.alreadyOnWhatnot,
        adopted: created.adopted,
        created: created.created,
        skipped: created.skipped,
        failed: [...result.whatnot.failed, ...created.failed],
      };
    }
    // Then the recorded Etsy/TikTok listings follow the count back down (and up).
    const etsyQty = await etsyQuantityStep({ tenantId, products });
    const tiktokQty = await tiktokQuantityStep({ products });
    const added = await newListingsStep({ tenantId, listings: ebay.listings, products, blocked: plan.blocked });
    if (added) {
      result.newListings = added;
      result.failed.push(...added.failed);
      for (const a of added.added) console.log(`  NEW ${a.sku}: ${a.title} (${a.quantity})`);
      for (const h of added.held) console.log(`  HELD ${h.sku}: ${h.reason}`);
    }
    const freshProducts = added?.added.length
      ? await rest(`products?select=id,sku,title,quantity,status,ebay_listing_id,last_ebay_quantity&tenant_id=eq.${tenantId}&limit=5000`).catch(() => products)
      : products;
    const channelCreates = await channelNewItemsStep({ ebay, tenantId, products: freshProducts, blocked: plan.blocked, config });
    if (channelCreates && Object.keys(channelCreates).length) result.channelCreates = channelCreates;
    // Orders last, with freshly read products, so a sale of an item saved a moment ago finds its SKU.
    const orders = await ordersStep({ tenantId, rest, products: freshProducts });
    if (orders) {
      result.orders = orders;
      result.failed.push(...orders.failed);
      console.log(`  ORDERS: saved ${orders.saved.length}, changed ${orders.updated.length}, failed ${orders.failed.length}`);
    }
    const { createClient } = require("@supabase/supabase-js");
    const { EbayConnector } = require("../lib/channels/apiConnectors");
    const fees = await feesStep({ db: createClient(url, key), tenantId, getToken: () => new EbayConnector()._getAccessToken(tenantId) });
    if (fees) {
      result.fees = fees;
      result.failed.push(...fees.failed);
      console.log(`  FEES: ${fees.detail || fees.failed[0].reason}`);
    }
    if (etsySales || etsyQty) result.etsy = { ...(etsySales ? { sales: etsySales.sales } : {}), ...(etsyQty || {}) };
    if (tiktokSales || tiktokQty) result.tiktok = { ...(tiktokSales ? { sales: tiktokSales.sales } : {}), ...(tiktokQty || {}) };
    const entry = logRun(result, ebay.map.size);
    const { postLoungeActivity } = require("../lib/buddy/loungeActivity");
    await postLoungeActivity({
      source: "bosslisters-stock-sync",
      kind: "stock_sync",
      title: `Stock sync: ${ebay.map.size} eBay checked, ${(result.applied || []).length + (result.ebayChanged || []).length} changed`,
      text: formatSyncReportLine(summarizeSyncRun(entry)),
      outcome: result.blocked || result.failed.length ? "failed" : "worked",
      at: entry.at,
      link: "/stock",
    });
    if (result.blocked || result.failed.length) process.exitCode = 1;
    return;
  }
  if (!args.live) {
    const fresh = planNewListings({ listings: ebay.listings, products });
    for (const l of fresh.add) console.log(`  would add ${l.sku}: ${l.title} (${l.quantity})`);
    for (const h of fresh.held) console.log(`  would hold ${h.sku}: ${h.reason}`);
    const orders = await ordersStep({ tenantId, rest, products, dryRun: true });
    for (const o of orders?.saved || []) console.log(`  would save eBay order ${o.orderId} (${o.status})`);
    for (const o of orders?.updated || []) console.log(`  would change eBay order ${o.orderId}: ${o.from} -> ${o.to}`);
    for (const f of orders?.failed || []) console.log(`  ${f.reason}`);
  }
  if (!args.live) { console.log(`\nPREVIEW ONLY. Nothing was changed.`); return; }

  if (plan.blocked) throw new Error("Plan is blocked. Nothing was changed.");
  const item = plan.items.find((i) => i.sku === args.sku);
  if (!item) throw new Error(`${args.sku} is not a counted product. Nothing was changed.`);
  if (item.error) throw new Error(`${args.sku}: ${item.error}. Nothing was changed.`);
  const product = rows.find((p) => p.sku === args.sku);
  const ebayLive = ebay.map.get(item.ebayListingId);

  // A listing missing from the active list is only zeroed when eBay itself says it sold or ended.
  if (item.ebayGone && item.newQty !== item.dbQty) {
    const why = await whyGone(ebay.fetcher, tenantId, item.ebayListingId).catch(() => "unknown");
    if (why !== "sold" && why !== "ended") throw new Error(`${args.sku} is missing from eBay's active list but eBay reports it as "${why}". Nothing was changed.`);
    item.notes.push(`eBay says: ${why}`);
    console.log(`  eBay says this listing is ${why}`);
  }

  // 1. Database first, atomically. If this does not apply, no channel is touched.
  if (item.newQty !== item.dbQty) {
    const runId = `${args.sku}:${item.dbQty}>${item.newQty}:${new Date().toISOString().slice(0, 16)}`;
    const out = await rest("rpc/set_inventory_count", {
      method: "POST",
      body: JSON.stringify({ p_tenant_id: tenantId, p_sku: args.sku, p_expected: item.dbQty, p_new: item.newQty, p_source: "reconcile", p_external_id: runId, p_ebay_baseline: ebayLive ?? 0, p_note: item.notes.join("; ") || null }),
    });
    const r = Array.isArray(out) ? out[0] : out;
    if (!r || !r.applied) throw new Error(`Database did not apply the count (${r ? r.reason : "no answer"}). No channel was changed.`);
    console.log(`  database: ${item.dbQty} -> ${item.newQty}`);
  }
  // 2. Channels. Each failure is reported; the next preview run shows what is still off.
  for (const a of item.actions) {
    try {
      if (a.channel === "shopify") { await setShopify(shopify.gql, shopify.map.get(args.sku).inventoryItemId, a.set); console.log(`  Shopify: -> ${a.set}`); }
      if (a.channel === "ebay" && a.manual) console.log(`  eBay: NOT changed. Josh needs to ${a.manual} (item ${item.ebayListingId}).`);
      if (a.channel === "ebay" && !a.manual) { await setEbay(ebay.fetcher, tenantId, item.ebayListingId, a.set); console.log(`  eBay: -> ${a.set}`); }
    } catch (err) {
      console.log(`  ${a.channel}: FAILED ${err.message}`);
      process.exitCode = 1;
    }
  }
  // 3. Record the Shopify baseline so the next run can tell a sale from drift.
  const listing = listingByProduct.get(product.id);
  if (args.shopify && listing && !process.exitCode) {
    await rest(`marketplace_listings?id=eq.${listing.id}`, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ listed_quantity: item.newQty, last_synced_at: new Date().toISOString() }) });
  }
  console.log(process.exitCode ? "\nDONE WITH FAILURES: run the preview again." : "\nDONE.");
}

/** Applies every safe step of the plan. Database only. Returns what was done, held and failed. */
async function runAuto({ plan, ebay, tenantId, rest, ebayWrites = false, changeEbay = { set: setEbay, end: endEbay } }) {
  const steps = autoSteps(plan, { ebayWrites });
  const result = { blocked: steps.blocked, applied: [], ebayChanged: [], held: [...steps.held], failed: [] };
  if (steps.blocked) { console.log(`\nAUTOMATIC RUN STOPPED: ${steps.blocked}. Nothing was changed.`); return result; }
  const stamp = new Date().toISOString().slice(0, 16);
  for (const step of steps.apply) {
    try {
      let note = "automatic sync";
      if (step.needsEbayProof) {
        const why = await whyGone(ebay.fetcher, tenantId, step.ebayListingId).catch(() => "unknown");
        if (why !== "sold" && why !== "ended") { result.held.push({ sku: step.sku, reason: `missing from eBay's live list, but eBay reports it as "${why}"` }); continue; }
        note = `automatic sync; eBay says: ${why}`;
      }
      const out = await rest("rpc/set_inventory_count", {
        method: "POST",
        body: JSON.stringify({ p_tenant_id: tenantId, p_sku: step.sku, p_expected: step.from, p_new: step.to, p_source: "reconcile", p_external_id: `${step.sku}:${step.from}>${step.to}:${stamp}`, p_ebay_baseline: step.baseline !== undefined ? step.baseline : (ebay.map.get(step.ebayListingId) ?? 0), p_note: note }),
      });
      const r = Array.isArray(out) ? out[0] : out;
      if (!r || !r.applied) { result.failed.push({ sku: step.sku, reason: r ? r.reason : "no answer from the database" }); continue; }
      result.applied.push({ sku: step.sku, from: step.from, to: step.to });
      console.log(`  ${step.sku}: ${step.from} -> ${step.to}`);
    } catch (err) {
      result.failed.push({ sku: step.sku, reason: err.message });
    }
  }
  // eBay last, and only for items whose count is already right in BossListers.
  const notReady = new Set([...result.failed, ...result.held].map((x) => x.sku));
  for (const step of steps.ebay) {
    if (notReady.has(step.sku)) continue;
    try {
      if (step.end) await changeEbay.end(ebay.fetcher, tenantId, step.ebayListingId);
      else await changeEbay.set(ebay.fetcher, tenantId, step.ebayListingId, step.set, step.variationSku);
      result.ebayChanged.push({ sku: step.sku, set: step.set, ended: step.end });
      console.log(`  eBay ${step.sku}: ${step.end ? "listing ended" : "quantity -> " + step.set}`);
    } catch (err) {
      result.failed.push({ sku: step.sku, reason: `eBay: ${err.message}` });
    }
  }
  for (const h of result.held) console.log(`  HELD ${h.sku}: ${h.reason}`);
  for (const f of result.failed) console.log(`  FAILED ${f.sku}: ${f.reason}`);
  console.log(`\nAUTOMATIC RUN: changed ${result.applied.length}, eBay changes ${result.ebayChanged.length}, held ${result.held.length}, failed ${result.failed.length}.`);
  return result;
}

/**
 * Whatnot leg, part 1 (before the plan): new Whatnot orders lower eBay. Never throws: a Whatnot
 * problem is reported and the eBay sync carries on. Returns null when Whatnot isn't set up.
 * Group listings count per item: a "choices" sale lowers that choice on eBay, a "lot" sale
 * lowers the database count directly (only surplus units are sellable on Whatnot, so the lot
 * itself never moves) through set_inventory_count — the same count function the plan uses.
 */
async function whatnotSalesStep({ ebay, tenantId, products, config, rest = null, groupModes = null, deps = {} }) {
  if (!deps.whatnot && !process.env.WHATNOT_API_TOKEN) return null;
  const ws = require("../lib/whatnotSync");
  const ctx = {
    whatnot: deps.whatnot || new (require("../lib/channels/WhatnotConnector").WhatnotConnector)(),
    syncState: deps.syncState || ws.loadState(),
    listingIdFor: ws.listingIdFinder(products),
    sales: { ordersRead: 0, ebayLowered: [], dbLowered: [], held: [], failed: [] },
  };
  const changeDb = deps.changeDb !== undefined
    ? deps.changeDb
    : (rest ? makeWhatnotDbLower({ rest, tenantId }) : null);
  try {
    ctx.sales = await ws.applyWhatnotOrders({
      whatnot: ctx.whatnot,
      syncState: ctx.syncState,
      ordersState: deps.ordersState || ws.loadOrdersState(),
      saveOrders: deps.saveOrders || ws.saveOrdersState,
      ebayMap: ebay.map,
      listingIdFor: ctx.listingIdFor,
      enabled: config.whatnotSalesLowerEbay === true,
      changeEbay: deps.changeEbay || { set: (id, qty, sku) => setEbay(ebay.fetcher, tenantId, id, qty, sku), end: (id) => endEbay(ebay.fetcher, tenantId, id) },
      groupVariations: ebay.variations,
      groupModes: deps.groupModes || groupModes,
      changeDb,
      logChange: deps.logChange || logWhatnotChange,
    });
  } catch (err) {
    ctx.sales.failed.push({ reason: `Whatnot orders: ${String(err.message).slice(0, 200)}` });
  }
  for (const c of ctx.sales.ebayLowered) console.log(`  Whatnot sale ${c.order}: eBay ${c.sku} ${c.from} -> ${c.to}${c.ended ? " (listing ended)" : c.variation ? " (one choice)" : ""}`);
  for (const c of ctx.sales.dbLowered) console.log(`  Whatnot sale ${c.order}: ${c.sku} in stock ${c.already ? "already counted" : `${c.from} -> ${c.to}`}`);
  return ctx;
}

/**
 * Lowers one product's BossListers count for a Whatnot sale of an item that lives in an eBay
 * lot. Uses set_inventory_count — the one count function — with an idempotency key from the
 * order line, so a retried run can never count the same sale twice.
 */
function makeWhatnotDbLower({ rest, tenantId }) {
  return async ({ sku, sold, externalId, note }) => {
    const rows = await rest(`products?select=sku,quantity&tenant_id=eq.${tenantId}&sku=eq.${encodeURIComponent(sku)}&limit=1`);
    const row = Array.isArray(rows) ? rows[0] : null;
    if (!row) return { ok: false, reason: "no such product" };
    const from = Number(row.quantity);
    const to = Math.max(0, from - sold);
    const out = await rest("rpc/set_inventory_count", {
      method: "POST",
      body: JSON.stringify({ p_tenant_id: tenantId, p_sku: sku, p_expected: from, p_new: to, p_source: "reconcile", p_external_id: externalId, p_ebay_baseline: null, p_note: note || "Whatnot sale of a lot item" }),
    });
    const r = Array.isArray(out) ? out[0] : out;
    if (r && r.applied) return { ok: true, from, to };
    if (r && r.reason === "already applied") return { ok: true, already: true };
    return { ok: false, reason: r ? r.reason : "no answer from the database" };
  };
}

/** Whatnot leg, part 2 (after the plan): Whatnot quantities follow eBay down. Never throws. */
async function whatnotQuantityStep({ whatnot, ebay, tenantId, blocked, products = [], groupModes = null, deps = {} }) {
  const ws = require("../lib/whatnotSync");
  const counts = new Map(products.filter((p) => p && p.sku != null).map((p) => [String(p.sku), Number(p.quantity)]));
  let qty = { lowered: [], raised: [], held: [], failed: [] };
  try {
    qty = await ws.pushWhatnotQuantities({
      whatnot: whatnot.whatnot,
      syncState: whatnot.syncState,
      ebayMap: ebay.map,
      listingIdFor: whatnot.listingIdFor,
      blocked,
      whyGone: deps.whyGone || ((id) => whyGone(ebay.fetcher, tenantId, id)),
      groupVariations: ebay.variations,
      groupModes: deps.groupModes || groupModes,
      counts: deps.counts || counts,
      saveSync: deps.saveSync || ws.saveState,
      logChange: deps.logChange || logWhatnotChange,
    });
  } catch (err) {
    qty.failed.push({ reason: `Whatnot quantities: ${String(err.message).slice(0, 200)}` });
  }
  const s = whatnot.sales;
  for (const h of [...s.held, ...qty.held]) console.log(`  WHATNOT HELD ${h.sku}: ${h.reason}`);
  for (const f of [...s.failed, ...qty.failed]) console.log(`  WHATNOT FAILED ${f.sku || f.order || ""}: ${f.reason}`);
  console.log(`WHATNOT: orders read ${s.ordersRead}, eBay lowered ${s.ebayLowered.length}, Whatnot lowered ${qty.lowered.length}, raised ${qty.raised.length}, held ${s.held.length + qty.held.length}, failed ${s.failed.length + qty.failed.length}.`);
  return { ordersRead: s.ordersRead, ebayLowered: s.ebayLowered, lowered: qty.lowered, raised: qty.raised, held: [...s.held, ...qty.held], failed: [...s.failed, ...qty.failed] };
}

/**
 * Whatnot leg, part 3: every live eBay item not yet on Whatnot gets created as a stock listing
 * (buy_it_now, reserve_for_live: false, never in a show). Looks up by SKU first so duplicates
 * cannot happen; skipped items (unknown category, missing weight, no photo) are saved for Needs Josh.
 * Never throws.
 */
async function whatnotCreateStep({ whatnot, ebay, tenantId, blocked, config = {}, deps = {} }) {
  const ws = require("../lib/whatnotSync");
  let out = { ebayLive: (ebay.listings || []).length, alreadyOnWhatnot: 0, adopted: [], created: [], skipped: [], failed: [] };
  if (config.whatnotCreateNewItems === false) return out;
  try {
    let cachedToken = null;
    const getItem = deps.getItem || (async (itemId) => {
      if (!cachedToken) cachedToken = await ebay.fetcher.connector._getAccessToken(tenantId);
      return ws.getEbayItem(ebay.fetcher, cachedToken, itemId);
    });
    out = await ws.createMissingWhatnotItems({
      whatnot: whatnot.whatnot,
      syncState: whatnot.syncState,
      listings: ebay.listings || [],
      getItem,
      blocked,
      digitalSkus: config.digitalSkus || [],
      live: deps.live !== undefined ? deps.live : true,
      limit: deps.limit !== undefined ? deps.limit : Infinity,
      saveSync: deps.saveSync || ws.saveState,
      logChange: deps.logChange || logWhatnotChange,
      catalogIndex: deps.catalogIndex || null,
    });
  } catch (err) {
    out.failed.push({ reason: `Whatnot creates: ${String(err.message).slice(0, 200)}` });
  }
  for (const c of out.created) console.log(`  WHATNOT CREATED ${c.sku}: ${c.title} -> product ${c.productId || "(dry-run)"} ($${c.price}, qty ${c.quantity})`);
  for (const a of out.adopted) console.log(`  WHATNOT ADOPTED ${a.sku}: already on Whatnot as product ${a.productId}`);
  for (const s of out.skipped) console.log(`  WHATNOT SKIPPED ${s.sku}: ${s.reason}`);
  for (const f of out.failed) console.log(`  WHATNOT CREATE FAILED ${f.sku || ""}: ${f.reason}`);
  console.log(`WHATNOT NEW: eBay live ${out.ebayLive}, already on Whatnot ${out.alreadyOnWhatnot} (adopted ${out.adopted.length}), created ${out.created.length}, skipped ${out.skipped.length}, failed ${out.failed.length}.`);
  return out;
}

/**
 * Other connected stock channels (Facebook Catalog, Bonanza, Etsy, TikTok Shop, WooCommerce, Amazon):
 * applies the same lookup-before-create new-item rule so a new eBay item reaches every connected site.
 * Never throws.
 */
async function channelNewItemsStep({ ebay, tenantId, products = [], blocked, config = {}, deps = {} }) {
  if (config.channelCreateNewItems === false) return null;
  const { syncNewItemsToConnectedChannels } = require("../lib/channelNewItems");
  const ws = require("../lib/whatnotSync");
  try {
    let cachedToken = null;
    const getItem = deps.getItem || (async (itemId) => {
      if (!cachedToken) cachedToken = await ebay.fetcher.connector._getAccessToken(tenantId);
      return ws.getEbayItem(ebay.fetcher, cachedToken, itemId);
    });
    const byChannel = await syncNewItemsToConnectedChannels({
      tenantId,
      listings: ebay.listings || [],
      products,
      getItem,
      blocked,
      digitalSkus: config.digitalSkus || [],
      live: deps.live !== undefined ? deps.live : true,
      limit: deps.limit !== undefined ? deps.limit : Infinity,
      env: deps.env || process.env,
      channelState: deps.channelState || null,
      saveState: deps.saveState || null,
      logChange: deps.logChange || logWhatnotChange,
      adapters: deps.adapters || null,
    });
    for (const [id, r] of Object.entries(byChannel)) {
      console.log(`CHANNEL NEW (${id}): eBay live ${r.ebayLive}, already on site ${r.alreadyOnSite} (adopted ${r.adopted.length}), created ${r.created.length}, skipped ${r.skipped.length}, failed ${r.failed.length}.`);
    }
    return byChannel;
  } catch (err) {
    console.log(`CHANNEL NEW FAILED: ${String(err.message).slice(0, 200)}`);
    return null;
  }
}

// ---------------------------------------------------------------- Etsy + TikTok
// The same two legs Whatnot already has, for the sites that now carry
// buyer-selectable options:
//   sales   — a sale there lowers the ONE stock count (set_inventory_count),
//             so every other site drops on the next automatic run;
//   quantity — the count is pushed back to that site's listing(s), recorded in
//             products.listing_config.platforms when the group was posted.
// Handled order/receipt ids live in data/-state files: no sale counts twice,
// and the first run only adopts "now" — history is never replayed.

const STATE_DIR = path.join(process.cwd(), "data");

function loadJsonState(file, fallback) {
  try {
    if (!fs.existsSync(file)) return fallback;
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

function saveJsonState(file, value) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  } catch (err) {
    console.error(`Could not write ${file}: ${err.message}`);
  }
}

/** Etsy/TikTok timestamps as epoch seconds, whichever unit they arrive in. */
function epochSeconds(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return n > 1e12 ? Math.floor(n / 1000) : Math.floor(n);
}

/**
 * One platform sale against the single stock engine. A lot/parent SKU lowers
 * every member (the lot contains all of them); anything else lowers its own
 * row. Idempotent inside the engine — the seen-id list keeps receipts/orders
 * from ever counting twice.
 */
async function applyPlatformSale({ products, changeDb, sku, sold, externalId, note, sales, ref }) {
  const key = String(sku);
  const row = (products || []).find((p) => p && p.sku != null && String(p.sku) === key);
  if (!row) return; // not one of ours — not an error
  const children = (products || []).filter((p) => p && p.parent_sku != null && String(p.parent_sku) === key);
  const targets = children.length ? children : [row];
  for (const target of targets) {
    const out = await changeDb({ sku: String(target.sku), sold, externalId, note });
    if (out && out.ok) {
      sales.lowered.push({ order: ref, sku: String(target.sku), from: out.from, to: out.to, already: out.already === true });
    } else {
      sales.failed.push({ order: ref, sku: String(target.sku), reason: (out && out.reason) || "the stock engine said no" });
    }
  }
}

/** Etsy leg, part 1 (before the plan): a paid receipt lowers the count. Never throws. */
async function etsySalesStep({ tenantId, products, config, rest = null, deps = {} }) {
  if (!config || config.etsySalesLowerStock !== true) return null;
  if (!deps.etsy && !process.env.ETSY_KEYSTRING) return null;
  const sales = { ordersRead: 0, lowered: [], held: [], failed: [] };
  const changeDb = deps.changeDb !== undefined
    ? deps.changeDb
    : (rest ? makeWhatnotDbLower({ rest, tenantId }) : null);
  if (!changeDb) return null;

  const stateFile = path.join(STATE_DIR, "etsy-orders-state.json");
  let state = deps.state !== undefined ? deps.state : loadJsonState(stateFile, null);
  if (!state) {
    // First run: adopt "now". Older receipts already live in the counts.
    state = { adoptedAt: new Date().toISOString(), minLastModified: Math.floor(Date.now() / 1000), seen: [] };
    saveJsonState(stateFile, state);
    return { sales, adopted: true };
  }
  try {
    const connector = deps.etsy || new EtsyConnector();
    const receipts = await connector.listReceipts(tenantId, { minLastModified: state.minLastModified || 0 });
    for (const receipt of receipts) {
      const id = String(receipt.receipt_id);
      if ((state.seen || []).includes(id)) continue;
      state.seen = [...(state.seen || []), id].slice(-500);
      sales.ordersRead += 1;
      if (receipt.was_canceled) continue;
      for (const t of receipt.transactions || []) {
        if (!t || !t.sku) {
          sales.held.push({ order: id, reason: "an Etsy receipt line has no SKU" });
          continue;
        }
        await applyPlatformSale({
          products,
          changeDb,
          sku: t.sku,
          sold: Number(t.quantity) || 1,
          externalId: `etsy:${id}`,
          note: `Etsy sale (receipt ${id})`,
          sales,
          ref: id,
        });
      }
      const modified = epochSeconds(receipt.last_modified);
      if (modified > (state.minLastModified || 0)) state.minLastModified = modified;
    }
    if (deps.state === undefined) saveJsonState(stateFile, state);
  } catch (err) {
    sales.failed.push({ reason: `Etsy receipts: ${String(err.message).slice(0, 200)}` });
  }
  for (const c of sales.lowered) {
    console.log(`  Etsy sale ${c.order}: ${c.sku} in stock ${c.already ? "already counted" : `${c.from} -> ${c.to}`}`);
  }
  return { sales };
}

/** TikTok leg, part 1 (before the plan): a paid order lowers the count. Never throws. */
async function tiktokSalesStep({ tenantId, products, config, rest = null, deps = {} }) {
  if (!config || config.tiktokSalesLowerStock !== true) return null;
  if (!deps.tiktok && !process.env.TIKTOK_SHOP_APP_KEY) return null;
  const sales = { ordersRead: 0, lowered: [], held: [], failed: [] };
  const changeDb = deps.changeDb !== undefined
    ? deps.changeDb
    : (rest ? makeWhatnotDbLower({ rest, tenantId }) : null);
  if (!changeDb) return null;

  const stateFile = path.join(STATE_DIR, "tiktok-orders-state.json");
  let state = deps.state !== undefined ? deps.state : loadJsonState(stateFile, null);
  if (!state) {
    state = { adoptedAt: new Date().toISOString(), since: Math.floor(Date.now() / 1000), seen: [] };
    saveJsonState(stateFile, state);
    return { sales, adopted: true };
  }
  try {
    const connector = deps.tiktok || new TikTokShopConnector();
    const orders = await connector.searchOrders({ tenantId, createTimeGe: state.since || 0 });
    for (const order of orders) {
      const id = String(order.order_id);
      if ((state.seen || []).includes(id)) continue;
      state.seen = [...(state.seen || []), id].slice(-500);
      sales.ordersRead += 1;
      const status = String(order.order_status || "");
      // Not firm sales: unpaid, in the cancel window, or cancelled.
      if (status === "CANCELLED" || status === "UNPAID" || status === "ON_HOLD") continue;
      for (const line of order.line_items || []) {
        // TikTok's line-item SKU field has appeared under a few names; the
        // first present wins and an absent one is held, never guessed.
        const sku = line.seller_sku || line.sku || line.sku_name;
        if (!sku) {
          sales.held.push({ order: id, reason: "a TikTok order line has no seller SKU" });
          continue;
        }
        await applyPlatformSale({
          products,
          changeDb,
          sku,
          sold: Number(line.quantity) || 1,
          externalId: `tiktok:${id}`,
          note: `TikTok Shop sale (order ${id})`,
          sales,
          ref: id,
        });
      }
      const created = epochSeconds(order.create_time);
      if (created > (state.since || 0)) state.since = created;
    }
    if (deps.state === undefined) saveJsonState(stateFile, state);
  } catch (err) {
    sales.failed.push({ reason: `TikTok orders: ${String(err.message).slice(0, 200)}` });
  }
  for (const c of sales.lowered) {
    console.log(`  TikTok sale ${c.order}: ${c.sku} in stock ${c.already ? "already counted" : `${c.from} -> ${c.to}`}`);
  }
  return { sales };
}

/** Groups the rows that recorded an Etsy/TikTok listing id when the group posted. */
function rowsByPlatformListing(products, platformKey) {
  const byListing = new Map();
  for (const row of products || []) {
    const platforms = row && row.listing_config && row.listing_config.platforms;
    const ref = platforms && (platforms[platformKey] || (platformKey === "tiktok-shop" && platforms.tiktok));
    if (!ref || !ref.listing_id) continue;
    const key = String(ref.listing_id);
    if (!byListing.has(key)) byListing.set(key, { lot: ref.lot === true, lotSku: ref.sku || null, items: [] });
    byListing.get(key).items.push(row);
  }
  return byListing;
}

/** Etsy leg, part 2 (after the plan): absolute quantities via read → adjust → PUT. Never throws. */
async function etsyQuantityStep({ tenantId, products, deps = {} }) {
  if (!deps.etsy && !process.env.ETSY_KEYSTRING) return null;
  const byListing = rowsByPlatformListing(products, "etsy");
  if (!byListing.size) return null;
  const connector = deps.etsy || new EtsyConnector();
  const qty = { pushed: [], held: [], failed: [] };
  for (const [listingId, group] of byListing) {
    try {
      const updates = group.lot
        ? [{ sku: group.lotSku || group.items[0].sku, quantity: Math.min(...group.items.map((r) => Math.max(0, Number(r.quantity) || 0))) }]
        : group.items.map((r) => ({ sku: String(r.sku), quantity: Math.max(0, Number(r.quantity) || 0) }));
      const out = await connector.setInventoryQuantities(tenantId, listingId, updates);
      qty.pushed.push(...(out.pushed || []).map((p) => ({ listingId, ...p })));
      qty.held.push(...(out.held || []).map((h) => ({ listingId, ...h })));
    } catch (err) {
      qty.failed.push({ listingId, reason: String(err.message).slice(0, 200) });
    }
  }
  for (const p of qty.pushed) console.log(`  Etsy qty ${p.sku} -> ${p.quantity} (listing ${p.listingId})`);
  for (const h of qty.held) console.log(`  ETSY QTY HELD ${h.sku}: ${h.reason}`);
  for (const f of qty.failed) console.log(`  ETSY QTY FAILED ${f.listingId}: ${f.reason}`);
  return qty;
}

/** TikTok leg, part 2: INCREMENTAL deltas from our own last-pushed baseline
 * (or TikTok's own reported stock on the first push). Never throws. */
async function tiktokQuantityStep({ products, deps = {} }) {
  if (!deps.tiktok && !process.env.TIKTOK_SHOP_APP_KEY) return null;
  const byProduct = rowsByPlatformListing(products, "tiktok-shop");
  if (!byProduct.size) return null;
  const connector = deps.tiktok || new TikTokShopConnector();
  const stateFile = path.join(STATE_DIR, "tiktok-qty-state.json");
  const state = deps.state !== undefined ? deps.state : loadJsonState(stateFile, { products: {} });
  const qty = { pushed: [], held: [], failed: [] };
  let warehouseId = deps.warehouseId || null;
  for (const [productId, group] of byProduct) {
    try {
      const target = {};
      if (group.lot) {
        target[group.lotSku || group.items[0].sku] = Math.min(...group.items.map((r) => Math.max(0, Number(r.quantity) || 0)));
      } else {
        for (const r of group.items) target[String(r.sku)] = Math.max(0, Number(r.quantity) || 0);
      }
      const remembered = state.products && state.products[productId];
      let current = remembered ? { ...remembered.qty } : null;
      let ids = remembered ? { ...remembered.ids } : null;
      if (!current || !ids) {
        const read = await connector.getProductSkus(productId);
        ids = read.skuIdBySellerSku;
        current = read.current;
        if (!current) {
          qty.held.push({ productId, reason: "TikTok did not report current stock — no baseline, nothing pushed" });
          continue;
        }
      }
      if (!warehouseId) warehouseId = await connector.getWarehouseId();
      if (!warehouseId) {
        qty.held.push({ productId, reason: "the TikTok shop has no warehouse to stock" });
        continue;
      }
      const deltas = [];
      for (const [sku, want] of Object.entries(target)) {
        const have = current[sku];
        if (have == null) {
          qty.held.push({ productId, sku, reason: "no current TikTok stock reported for this SKU" });
          continue;
        }
        if (!ids[sku]) {
          qty.held.push({ productId, sku, reason: "TikTok did not report this SKU's id" });
          continue;
        }
        const delta = want - have;
        if (!delta) continue;
        deltas.push({ sku, delta, want });
      }
      for (const d of deltas) {
        await connector.updateSkuQuantity({ productId, skuId: ids[d.sku], sellerSku: d.sku, warehouseId, delta: d.delta });
        qty.pushed.push({ productId, sku: d.sku, to: d.want, delta: d.delta });
      }
      if (deltas.length || !remembered) {
        const nextQty = { ...current };
        for (const d of deltas) nextQty[d.sku] = d.want;
        state.products = state.products || {};
        state.products[productId] = { qty: nextQty, ids, at: new Date().toISOString() };
      }
    } catch (err) {
      qty.failed.push({ productId, reason: String(err.message).slice(0, 200) });
    }
  }
  if (deps.state === undefined) saveJsonState(stateFile, state);
  for (const p of qty.pushed) console.log(`  TikTok qty ${p.sku} -> ${p.to} (delta ${p.delta > 0 ? "+" : ""}${p.delta})`);
  for (const h of qty.held) console.log(`  TIKTOK QTY HELD ${h.sku || h.productId}: ${h.reason}`);
  for (const f of qty.failed) console.log(`  TIKTOK QTY FAILED ${f.productId}: ${f.reason}`);
  return qty;
}

function appendLog(entry) {
  try {
    fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });
    fs.appendFileSync(LOG_FILE, JSON.stringify(entry) + "\n", "utf8");
  } catch (err) {
    console.error(`Could not write the run log: ${err.message}`);
  }
}

/** One line for every Whatnot change, in the same JSON-per-line style as the run line. */
function logWhatnotChange(change) {
  appendLog({ at: new Date().toISOString(), ...change });
}

/** One line per run, so anyone can see when it last ran and what it did. */
function logRun(result, ebayLive) {
  const entry = {
    at: new Date().toISOString(),
    ebayLive,
    blocked: result.blocked,
    applied: result.applied,
    ebayChanged: result.ebayChanged || [],
    held: result.held,
    failed: result.failed,
    ...(result.newListings ? { newListings: result.newListings } : {}),
    ...(result.orders ? { orders: result.orders } : {}),
    ...(result.fees ? { fees: result.fees } : {}),
    ...(result.whatnot ? { whatnot: result.whatnot } : {}),
    ...(result.channelCreates ? { channelCreates: result.channelCreates } : {}),
    ...(result.etsy ? { etsy: result.etsy } : {}),
    ...(result.tiktok ? { tiktok: result.tiktok } : {}),
  };
  appendLog(entry);
  console.log(formatSyncReportLine(summarizeSyncRun(entry)));
  return entry;
}

module.exports = {
  parseArgs,
  readShopify,
  setShopify,
  whyGone,
  runAuto,
  whatnotSalesStep,
  whatnotQuantityStep,
  whatnotCreateStep,
  channelNewItemsStep,
  makeWhatnotDbLower,
  etsySalesStep,
  etsyQuantityStep,
  tiktokSalesStep,
  tiktokQuantityStep,
  applyPlatformSale,
  loadJsonState,
  saveJsonState,
  CONFIRM_WORD,
  AUTO_CONFIRM_WORD,
};

if (require.main === module) {
  main().catch((err) => {
    console.error(`ERROR: ${err.message}`);
    if (process.argv.includes("--auto")) logRun({ blocked: `run failed: ${err.message}`.slice(0, 300), applied: [], held: [], failed: [] }, null);
    process.exit(1);
  });
}

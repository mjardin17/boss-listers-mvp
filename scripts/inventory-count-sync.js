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
  return { map, variations, fetcher };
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
    products = await rest(`products?select=id,sku,quantity,status,ebay_listing_id,last_ebay_quantity&tenant_id=eq.${tenantId}&limit=5000`);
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
  const whatnot = args.auto ? await whatnotSalesStep({ ebay, tenantId, products, config, rest, groupModes }) : null;
  const plan = planCounts({ products: rows, ebay: ebay.map, shopify: shopify.map, digitalSkus: config.digitalSkus || [], acceptGone: args.acceptGone, groupVariations: ebay.variations });

  console.log(`eBay live listings: ${ebay.map.size} | Shopify products: ${shopify.map.size} | database products: ${products.length}`);
  printPlan(plan, args.sku);
  if (args.auto) {
    const result = await runAuto({ plan, ebay, tenantId, rest, ebayWrites: config.ebayWritesEnabled === true });
    if (whatnot) result.whatnot = await whatnotQuantityStep({ whatnot, ebay, tenantId, blocked: plan.blocked, products, groupModes });
    logRun(result, ebay.map.size);
    if (result.blocked || result.failed.length) process.exitCode = 1;
    return;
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
  appendLog({ at: new Date().toISOString(), ebayLive, blocked: result.blocked, applied: result.applied, ebayChanged: result.ebayChanged || [], held: result.held, failed: result.failed, ...(result.whatnot ? { whatnot: result.whatnot } : {}) });
}

module.exports = { parseArgs, readShopify, setShopify, whyGone, runAuto, whatnotSalesStep, whatnotQuantityStep, makeWhatnotDbLower, CONFIRM_WORD, AUTO_CONFIRM_WORD };

if (require.main === module) {
  main().catch((err) => {
    console.error(`ERROR: ${err.message}`);
    if (process.argv.includes("--auto")) logRun({ blocked: `run failed: ${err.message}`.slice(0, 300), applied: [], held: [], failed: [] }, null);
    process.exit(1);
  });
}

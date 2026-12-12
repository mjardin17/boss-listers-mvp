#!/usr/bin/env node
// One-time repair/import for marketplace sales. Dry-run unless --apply.
const { createClient } = require("@supabase/supabase-js");
const { EbayConnector, ShopifyConnector } = require("../lib/channels/apiConnectors");
const { platformSoldAt } = require("../lib/orderDates");

function parseArgs(argv = []) {
  const options = { apply: false, limit: 500, days: 90 };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--apply") options.apply = true;
    else if (argv[i] === "--limit") {
      const n = Number(argv[++i]);
      if (!Number.isInteger(n) || n < 1 || n > 5000) throw new Error("--limit must be an integer from 1 to 5000");
      options.limit = n;
    } else if (argv[i] === "--days") {
      const n = Number(argv[++i]);
      if (!Number.isInteger(n) || n < 1 || n > 365) throw new Error("--days must be an integer from 1 to 365");
      options.days = n;
    } else throw new Error(`Unknown argument: ${argv[i]}`);
  }
  return options;
}

async function getPlatformOrder(row, clients, fetchImpl = fetch) {
  const market = String(row.marketplace || "").toLowerCase();
  const id = String(row.marketplace_order_id || "");
  if (market === "ebay") {
    if (!clients.ebayTokenPromise) clients.ebayTokenPromise = clients.ebay._getAccessToken(row.tenant_id);
    const token = await clients.ebayTokenPromise;
    const response = await fetchImpl(`${EbayConnector.apiBase()}/sell/fulfillment/v1/order/${encodeURIComponent(id)}`, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      signal: AbortSignal.timeout(12_000),
    });
    if (!response.ok) throw new Error(`eBay order lookup failed (HTTP ${response.status})`);
    return response.json();
  }
  if (market === "shopify") {
    if (!clients.shopifyAuthPromise) clients.shopifyAuthPromise = clients.shopify._getAccessToken(row.tenant_id);
    const auth = await clients.shopifyAuthPromise;
    const host = auth.accountIdentifier || process.env.SHOPIFY_STORE_URL;
    if (!host) throw new Error("Shopify store domain is unavailable");
    const origin = ShopifyConnector.normalizeStoreOrigin(host);
    const shopifyId = id.match(/\d+$/)?.[0];
    if (!shopifyId) throw new Error("Shopify order ID is not usable");
    const response = await fetchImpl(`${origin}/admin/api/2024-10/orders/${encodeURIComponent(shopifyId)}.json?status=any`, {
      headers: { "X-Shopify-Access-Token": auth.accessToken || auth.token, Accept: "application/json" },
      signal: AbortSignal.timeout(12_000),
    });
    if (!response.ok) throw new Error(`Shopify order lookup failed (HTTP ${response.status})`);
    return response.json();
  }
  return null;
}

function normalizePlatformOrder(marketplace, payload) {
  const market = String(marketplace || "").toLowerCase();
  const order = payload?.order || payload?.data?.order || payload?.data || payload;
  if (!order || typeof order !== "object") return null;
  const soldAt = platformSoldAt(market, order);
  if (!soldAt) return null;

  if (market === "ebay") {
    const id = String(order.orderId || order.order_id || "");
    if (!id) return null;
    const items = (order.lineItems || []).map((line) => {
      const quantity = Number(line.quantity) || 1;
      const lineTotal = Number(line.lineItemCost?.value ?? line.lineItemCost ?? 0) || null;
      const unitPrice = lineTotal == null ? (Number(line.price?.value ?? 0) || null) : lineTotal / quantity;
      return { sku: line.sku || null, title: line.title || "eBay item", quantity, unit_price: unitPrice,
        subtotal: lineTotal, marketplace_item_id: line.legacyItemId || line.lineItemId || null };
    });
    return {
      marketplace: market, marketplace_order_id: id, sold_at: soldAt,
      order_status: order.orderFulfillmentStatus || order.orderPaymentStatus || "paid",
      total_price: Number(order.pricingSummary?.total?.value ?? order.total?.value ?? 0) || null,
      currency: order.pricingSummary?.total?.currency || order.total?.currency || "USD", items,
    };
  }
  if (market === "shopify") {
    const id = String(order.id || order.admin_graphql_api_id || order.name || "");
    if (!id) return null;
    const items = (order.line_items || []).map((line) => {
      const quantity = Number(line.quantity) || 1;
      const unitPrice = Number(line.price) || null;
      return { sku: line.sku || null, title: line.title || line.name || "Shopify item", quantity, unit_price: unitPrice,
        subtotal: unitPrice == null ? null : unitPrice * quantity, marketplace_item_id: line.product_id ? String(line.product_id) : null };
    });
    return {
      marketplace: market, marketplace_order_id: id, sold_at: soldAt,
      order_status: order.fulfillment_status || order.financial_status || "paid",
      total_price: Number(order.current_total_price ?? order.total_price ?? 0) || null,
      currency: order.currency || "USD", items,
    };
  }
  return null;
}

function normalizeMarketplaceEvent(event) {
  const market = String(event.marketplace || "").toLowerCase();
  const payload = event.payload || {};
  const body = payload.order || payload.data?.order || payload.data || payload;
  const soldAt = platformSoldAt(market, payload);
  if (!soldAt) return null; // created_at is only the event receipt time
  const normalized = normalizePlatformOrder(market, payload);
  if (normalized) return normalized;
  const id = String(body.orderId || body.order_id || body.id || event.event_key || "");
  if (!id) return null;
  const lines = Array.isArray(body.lineItems) ? body.lineItems : Array.isArray(body.line_items) ? body.line_items : [];
  const items = lines.length
    ? lines.map((line) => ({ sku: line.sku || line.seller_sku || null, title: line.title || line.name || `${market} item`, quantity: Number(line.quantity) || 1 }))
    : [{ sku: event.sku || null, title: body.title || `${market} item`, quantity: Number(event.quantity) || 1 }];
  return {
    marketplace: market, marketplace_order_id: id, sold_at: soldAt,
    order_status: body.order_status || body.status || "paid",
    total_price: Number(body.total_price ?? body.totalPrice ?? body.total ?? 0) || null,
    currency: body.currency || "USD", items,
  };
}

async function fetchRecentEbayOrders({ tenantId, clients, fetchImpl = fetch, days = 90, limit = 500 }) {
  if (!clients.ebayTokenPromise) clients.ebayTokenPromise = clients.ebay._getAccessToken(tenantId);
  const token = await clients.ebayTokenPromise;
  const end = new Date();
  const start = new Date(end.getTime() - days * 86_400_000);
  const rows = [];
  for (let offset = 0; offset < limit; offset += 100) {
    const filter = `creationdate:[${start.toISOString()}..${end.toISOString()}]`;
    const pageLimit = Math.min(100, limit - offset);
    const query = new URLSearchParams({ filter, limit: String(pageLimit), offset: String(offset) });
    const response = await fetchImpl(`${EbayConnector.apiBase()}/sell/fulfillment/v1/order?${query}`, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) throw new Error(`eBay order list failed (HTTP ${response.status})`);
    const body = await response.json();
    const page = Array.isArray(body.orders) ? body.orders : [];
    rows.push(...page);
    const total = Number(body.total);
    if (!page.length || page.length < pageLimit || (body.total != null && Number.isFinite(total) && rows.length >= total)) break;
  }
  return rows;
}

async function fetchRecentShopifyOrders({ tenantId, clients, fetchImpl = fetch, days = 90, limit = 500 }) {
  if (!clients.shopifyAuthPromise) clients.shopifyAuthPromise = clients.shopify._getAccessToken(tenantId);
  const auth = await clients.shopifyAuthPromise;
  const host = auth.accountIdentifier || process.env.SHOPIFY_STORE_URL;
  if (!host) throw new Error("Shopify store domain is unavailable");
  const origin = ShopifyConnector.normalizeStoreOrigin(host);
  const url = new URL(`${origin}/admin/api/2024-10/orders.json`);
  url.searchParams.set("status", "any");
  url.searchParams.set("limit", String(Math.min(250, limit)));
  url.searchParams.set("created_at_min", new Date(Date.now() - days * 86_400_000).toISOString());
  const rows = [];
  let nextUrl = url.toString();
  for (let page = 0; nextUrl && page < 20 && rows.length < limit; page += 1) {
    const response = await fetchImpl(nextUrl, {
      headers: { "X-Shopify-Access-Token": auth.accessToken || auth.token, Accept: "application/json" },
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) throw new Error(`Shopify order list failed (HTTP ${response.status})`);
    const body = await response.json();
    rows.push(...(Array.isArray(body.orders) ? body.orders : []));
    const link = response.headers?.get?.("link") || "";
    const next = link.match(/<([^>]+)>;\s*rel="next"/i)?.[1] || "";
    if (!next) break;
    const parsed = new URL(next);
    if (parsed.origin !== origin) throw new Error("Shopify pagination returned an unexpected host");
    nextUrl = parsed.toString();
  }
  return rows.slice(0, limit);
}

async function backfill({ env = process.env, argv = process.argv.slice(2), fetchImpl = fetch, log = console.log, db: injectedDb, clients: injectedClients } = {}) {
  const options = parseArgs(argv);
  const tenantId = env.PLATFORM_OWNER_TENANT_ID;
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY || !tenantId) {
    throw new Error("Set SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, and PLATFORM_OWNER_TENANT_ID first.");
  }
  const db = injectedDb || createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY);
  const { data, error } = await db.from("orders")
    .select("id,tenant_id,marketplace,marketplace_order_id,sold_at,raw_data")
    .eq("tenant_id", tenantId).is("sold_at", null)
    .order("created_at", { ascending: true }).limit(options.limit);
  if (error) throw new Error(`Could not read missing sale dates: ${error.message}`);

  const clients = injectedClients || { ebay: new EbayConnector(), shopify: new ShopifyConnector() };
  const rows = data || [];
  const candidates = new Map();
  for (let offset = 0; offset < rows.length; offset += 4) {
    await Promise.all(rows.slice(offset, offset + 4).map(async (row) => {
      const market = String(row.marketplace || "").toLowerCase();
      let lookupError = "";
      const payload = await getPlatformOrder(row, clients, fetchImpl).catch((err) => { lookupError = String(err.message || err); return null; });
      const soldAt = platformSoldAt(market, payload) || platformSoldAt(market, row.raw_data);
      if (soldAt) candidates.set(`${market}|${row.marketplace_order_id}`, { ...normalizePlatformOrder(market, payload), id: row.id, tenant_id: tenantId, marketplace: market, marketplace_order_id: row.marketplace_order_id, sold_at: soldAt, action: "update" });
      else log(`SKIP ${market} ${row.marketplace_order_id}: no platform sale date${lookupError ? ` (${lookupError.slice(0, 120)})` : ""}`);
    }));
  }

  // Historical marketplace webhook payloads can retain the platform timestamp
  // even when the corresponding public.orders record was never created. Never
  // substitute the event's database created_at (which is ingestion time).
  const { data: storedEvents, error: storedEventsError } = await db.from("marketplace_events")
    .select("event_key,marketplace,event_type,sku,quantity,payload,created_at")
    .eq("tenant_id", tenantId).eq("event_type", "sale").order("created_at", { ascending: false }).limit(options.limit);
  if (storedEventsError) log(`SOURCE marketplace_events: not read (${String(storedEventsError.message || storedEventsError).slice(0, 140)})`);
  for (const event of storedEvents || []) {
    const normalized = normalizeMarketplaceEvent(event);
    if (!normalized) {
      log(`SKIP event ${event.event_key}: payload has no recognized platform sale date`);
      continue;
    }
    const key = `${normalized.marketplace}|${normalized.marketplace_order_id}`;
    if (!candidates.has(key)) candidates.set(key, { ...normalized, tenant_id: tenantId, action: "event-payload" });
  }

  // The Shelfline feed also reads live eBay fulfillment orders; Shopify orders
  // can exist without any public.orders rows too. Import these sources into the
  // canonical table so backfills and later feed reads do not depend on that
  // transient storefront response being fetched at exactly the right moment.
  for (const [market, fetchOrders] of [
    ["ebay", fetchRecentEbayOrders], ["shopify", fetchRecentShopifyOrders],
  ]) {
    try {
      const payloads = await fetchOrders({ tenantId, clients, fetchImpl, days: options.days, limit: options.limit });
      for (const payload of payloads) {
        const normalized = normalizePlatformOrder(market, payload);
        if (!normalized) continue;
        const key = `${market}|${normalized.marketplace_order_id}`;
        if (!candidates.has(key)) candidates.set(key, { ...normalized, tenant_id: tenantId, action: "insert-or-update" });
      }
    } catch (err) {
      log(`SOURCE ${market}: not read (${String(err.message || err).slice(0, 140)})`);
    }
  }

  const plans = [];
  for (const candidate of candidates.values()) {
    const { data: existing, error: lookupError } = await db.from("orders")
      .select("id,sold_at").eq("tenant_id", tenantId).eq("marketplace", candidate.marketplace)
      .eq("marketplace_order_id", candidate.marketplace_order_id).maybeSingle();
    if (lookupError) throw new Error(`Could not check ${candidate.marketplace} ${candidate.marketplace_order_id}: ${lookupError.message}`);
    if (existing?.sold_at) continue;
    plans.push({ ...candidate, id: existing?.id || candidate.id || null, action: existing ? "update" : "insert" });
  }

  let insertedItems = 0;
  for (const plan of plans) {
    log(`${options.apply ? plan.action.toUpperCase() : "DRY RUN"} ${plan.marketplace} ${plan.marketplace_order_id}: sold_at = ${plan.sold_at}`);
    if (!options.apply) continue;
    if (plan.action === "update") {
      const { error: updateError } = await db.from("orders").update({ sold_at: plan.sold_at })
        .eq("id", plan.id).eq("tenant_id", tenantId).is("sold_at", null);
      if (updateError) throw new Error(`Could not update ${plan.marketplace} order ${plan.marketplace_order_id}: ${updateError.message}`);
      continue;
    }
    const { data: inserted, error: insertError } = await db.from("orders").insert({
      tenant_id: tenantId, marketplace: plan.marketplace, marketplace_order_id: plan.marketplace_order_id,
      sold_at: plan.sold_at, order_status: plan.order_status, total_price: plan.total_price,
      currency: plan.currency, notes: "Imported by sale-date backfill from the marketplace order API",
    }).select("id").single();
    if (insertError) throw new Error(`Could not import ${plan.marketplace} order ${plan.marketplace_order_id}: ${insertError.message}`);
    const items = (plan.items || []).map((item) => ({ ...item, order_id: inserted.id, tenant_id: tenantId, title: item.title || `${plan.marketplace} item` }));
    if (items.length) {
      const { error: itemError } = await db.from("order_items").insert(items);
      if (itemError) throw new Error(`Order ${plan.marketplace_order_id} saved but its items could not be imported: ${itemError.message}`);
      insertedItems += items.length;
    }
  }
  log(`${options.apply ? "Applied" : "Would repair/import"} ${plans.length} sale dates from ${rows.length} undated rows plus recent platform orders.`);
  if (options.apply) log(`Imported ${insertedItems} order line items.`);
  else log("Dry run only. Re-run with --apply to write these dates and missing marketplace orders.");
  return { apply: options.apply, scanned: rows.length, planned: plans.length, items: insertedItems };
}

if (require.main === module) {
  require("dotenv").config({ path: ".env.local" });
  backfill().catch((error) => { console.error(`[order-date backfill] ${error.message}`); process.exitCode = 1; });
}

module.exports = { backfill, fetchRecentEbayOrders, fetchRecentShopifyOrders, getPlatformOrder, normalizeMarketplaceEvent, normalizePlatformOrder, parseArgs };

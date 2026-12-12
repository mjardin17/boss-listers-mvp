#!/usr/bin/env node
// One-time repair for missing orders.sold_at values. Dry-run unless --apply.
const { createClient } = require("@supabase/supabase-js");
const { EbayConnector, ShopifyConnector } = require("../lib/channels/apiConnectors");
const { platformSoldAt } = require("../lib/orderDates");

function parseArgs(argv = []) {
  const options = { apply: false, limit: 500 };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--apply") options.apply = true;
    else if (argv[i] === "--limit") {
      const n = Number(argv[++i]);
      if (!Number.isInteger(n) || n < 1 || n > 5000) throw new Error("--limit must be an integer from 1 to 5000");
      options.limit = n;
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
  // Store/Payhip have no historical orders reader in this codebase. Their
  // webhook payload is checked below, but the ingestion date is never used.
  return null;
}

async function backfill({ env = process.env, argv = process.argv.slice(2), fetchImpl = fetch, log = console.log } = {}) {
  const options = parseArgs(argv);
  const tenantId = env.PLATFORM_OWNER_TENANT_ID;
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY || !tenantId) {
    throw new Error("Set SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, and PLATFORM_OWNER_TENANT_ID first.");
  }
  const db = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY);
  const { data, error } = await db.from("orders")
    .select("id,tenant_id,marketplace,marketplace_order_id,sold_at,raw_data")
    .eq("tenant_id", tenantId).is("sold_at", null)
    .order("created_at", { ascending: true }).limit(options.limit);
  if (error) throw new Error(`Could not read missing sale dates (apply the order sold-date migration first): ${error.message}`);

  const clients = { ebay: new EbayConnector(), shopify: new ShopifyConnector(), ebayToken: null, shopifyAuth: null };
  const plans = [];
  const rows = data || [];
  // Keep marketplace reads bounded while making a modest one-time repair practical.
  for (let offset = 0; offset < rows.length; offset += 4) {
    const batch = await Promise.all(rows.slice(offset, offset + 4).map(async (row) => {
      try {
        const market = String(row.marketplace || "").toLowerCase();
        let lookupError = "";
        const platformOrder = await getPlatformOrder(row, clients, fetchImpl).catch((err) => { lookupError = String(err.message || err); return null; });
        const soldAt = platformSoldAt(market, platformOrder) || platformSoldAt(market, row.raw_data);
        if (!soldAt) log(`SKIP ${market} ${row.marketplace_order_id}: no platform sale date${lookupError ? ` (${lookupError.slice(0, 120)})` : ""}`);
        return soldAt ? { id: row.id, marketplace: market, orderId: row.marketplace_order_id, soldAt } : null;
      } catch (err) {
        log(`SKIP ${row.marketplace} ${row.marketplace_order_id}: ${String(err.message || err).slice(0, 140)}`);
        return null;
      }
    }));
    plans.push(...batch.filter(Boolean));
  }

  for (const plan of plans) {
    log(`${options.apply ? "UPDATE" : "DRY RUN"} ${plan.marketplace} ${plan.orderId}: sold_at = ${plan.soldAt}`);
    if (!options.apply) continue;
    const { error: updateError } = await db.from("orders").update({ sold_at: plan.soldAt })
      .eq("id", plan.id).eq("tenant_id", tenantId).is("sold_at", null);
    if (updateError) throw new Error(`Could not update ${plan.marketplace} order ${plan.orderId}: ${updateError.message}`);
  }
  log(`${options.apply ? "Applied" : "Would update"} ${plans.length} of ${rows.length} missing sale dates${rows.length === options.limit ? " (limit reached; rerun with a higher --limit)" : ""}.`);
  if (!options.apply) log("Dry run only. Re-run with --apply to write these dates.");
  return { apply: options.apply, scanned: rows.length, planned: plans.length };
}

if (require.main === module) {
  require("dotenv").config({ path: ".env.local" });
  backfill().catch((error) => { console.error(`[order-date backfill] ${error.message}`); process.exitCode = 1; });
}

module.exports = { backfill, getPlatformOrder, parseArgs };

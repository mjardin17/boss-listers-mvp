/**
 * Inventory Sync Service
 *
 * Merges eBay inventory with the local Supabase database:
 * - Upserts products by (tenant_id, sku) using application-level SELECT -> UPDATE/INSERT
 *   (Zero reliance on database-level unique constraints or on_conflict)
 * - Tracks which products are on which marketplaces
 * - Updates quantities from eBay
 * - Handles conflicts and duplicates
 * - Records sync history and errors with best-effort sync_logs handling
 *
 * All operations are tenant-aware and use service_role for direct DB access.
 */

const crypto = require("crypto");

class InventorySyncService {
  constructor() {
    this.supabaseUrl = process.env.SUPABASE_URL;
    this.serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    this._validateConfig();
  }

  _validateConfig() {
    this.supabaseUrl = this.supabaseUrl || process.env.SUPABASE_URL;
    this.serviceRoleKey = this.serviceRoleKey || process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!this.supabaseUrl || !this.serviceRoleKey) {
      throw new Error(
        "Supabase not configured: SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY required"
      );
    }
  }

  /**
   * Execute Supabase REST query with service role privileges.
   * All sync operations use this to bypass RLS.
   *
   * @private
   * @param {string} path - REST API path
   * @param {object} [options] - Fetch options
   * @returns {Promise<Array|object|null>}
   */
  async _rest(path, options = {}) {
    const res = await fetch(`${this.supabaseUrl}/rest/v1/${path}`, {
      ...options,
      headers: {
        apikey: this.serviceRoleKey,
        Authorization: `Bearer ${this.serviceRoleKey}`,
        "Content-Type": "application/json",
        ...(options.headers || {}),
      },
    });

    if (!res.ok) {
      const detail = await res.text();
      const err = new Error(
        `Supabase ${options.method || "GET"} ${path} (HTTP ${res.status}): ${detail}`
      );
      err.statusCode = res.status;
      throw err;
    }

    if (res.status === 204) return null;
    const text = await res.text();
    if (!text || text.trim() === "") return null;
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }

  /**
   * Sync eBay inventory into the products table for a tenant.
   *
   * @param {string} tenantId - Tenant to sync for
   * @param {Array} ebayProducts - Array of normalized products from EbayInventoryFetcher
   * @param {object} [options] - Configuration
   * @param {boolean} [options.deduplicate=true] - Skip duplicate SKUs
   * @param {boolean} [options.updateMarketplaceLinks=true] - Track eBay on marketplace_listings
   * @param {boolean} [options.dryRun=false] - If true, simulate sync without database mutations
   * @returns {Promise<object>} Sync result: {created, updated, skipped, errors, conflicts, dryRun}
   */
  async syncEbayProducts(tenantId, ebayProducts, options = {}) {
    const {
      deduplicate = true,
      updateMarketplaceLinks = true,
      dryRun = false,
    } = options;

    if (!tenantId || !Array.isArray(ebayProducts)) {
      throw new Error("tenantId and ebayProducts array required");
    }

    console.log(
      `[InventorySyncService] Starting sync for tenant ${tenantId}: ${ebayProducts.length} products (dryRun: ${dryRun})`
    );

    const result = {
      created: 0,
      updated: 0,
      skipped: 0,
      errors: [],
      conflicts: [],
      dryRun: Boolean(dryRun),
      // EBAY FIRST step 1: eBay listings this sync saw for the very first
      // time (product row created), recorded once in new_ebay_listings.
      newListings: [],
    };

    // Track which SKUs we've seen to detect duplicates in this batch
    const seenSkus = new Set();

    for (const product of ebayProducts) {
      try {
        // Validate product has required fields
        if (!product.sku) {
          result.errors.push({
            product: product.title || "(Unknown)",
            error: "Missing SKU",
          });
          continue;
        }

        // Detect duplicate SKUs in this batch
        if (deduplicate && seenSkus.has(product.sku)) {
          result.conflicts.push({
            sku: product.sku,
            title: product.title,
            reason: "Duplicate in batch",
          });
          result.skipped++;
          continue;
        }
        seenSkus.add(product.sku);

        // Upsert into products table via application-level SELECT -> UPDATE/INSERT
        const syncResult = await this._upsertProduct(
          tenantId,
          product,
          { dryRun }
        );

        if (syncResult.action === "created") {
          result.created++;
          // EBAY FIRST: a product row that did not exist a moment ago is a
          // NEW eBay listing. Record it once (lib/newEbayListings.js) so
          // /command can show "New from eBay". Best-effort: recording must
          // never break the inventory sync it rides on.
          if (!dryRun) {
            try {
              const { recordNewEbayListing } = require("./newEbayListings");
              const recorded = await recordNewEbayListing({
                tenantId,
                product,
                productId: syncResult.product_id || null,
                restCall: (p, o) => this._rest(p.replace(/^\//, ""), o),
              });
              if (recorded.recorded) {
                result.newListings.push({
                  sku: product.sku,
                  title: product.title || null,
                  price: product.price != null ? Number(product.price) : null,
                  imageUrl: product.imageUrl || null,
                  ebayListingId: product.ebayListingId || null,
                  productId: syncResult.product_id || null,
                });
              }
            } catch (err) {
              console.warn(`[InventorySyncService] New-listing record skipped for ${product.sku}:`, err.message);
            }
          }
        } else if (syncResult.action === "updated") {
          result.updated++;
        }

        // Update marketplace_listings if eBay entry exists and not in dryRun mode
        if (updateMarketplaceLinks && !dryRun) {
          await this._linkToMarketplace(
            tenantId,
            product.sku,
            "ebay"
          );
        }
      } catch (err) {
        console.error(`[InventorySyncService] Error syncing ${product.sku}:`, err.message);
        result.errors.push({
          sku: product.sku,
          title: product.title,
          error: err.message,
        });
      }
    }

    console.log(
      `[InventorySyncService] Sync complete: ` +
      `created=${result.created} updated=${result.updated} skipped=${result.skipped} errors=${result.errors.length} (dryRun: ${dryRun})`
    );

    return result;
  }

  /**
   * Upsert a single product into the products table.
   * Application-level check: SELECT by (tenant_id, sku) first, then UPDATE if exists, INSERT if not.
   * ZERO on_conflict used anywhere.
   *
   * @private
   * @param {string} tenantId - Tenant ID
   * @param {object} product - Normalized product from EbayInventoryFetcher
   * @param {object} [options] - Options (e.g. dryRun)
   * @returns {Promise<object>} {action: "created"|"updated", product_id: uuid}
   */
  async _upsertProduct(tenantId, product, options = {}) {
    const { dryRun = false } = options;

    const row = {
      tenant_id: tenantId,
      sku: product.sku,
      title: product.title,
      description: product.description,
      price: product.price,
      quantity: product.quantity,
      image_url: product.imageUrl,
      condition: product.condition,
      status: "active",
      source: "ebay",
      ebay_listing_id: product.ebayListingId,
      ebay_category_id: product.ebayCategoryId,
      last_ebay_price: product.price,
      last_ebay_quantity: product.quantity,
      synced_at: new Date().toISOString(),
    };
    // eBay's live list usually has no condition. Never overwrite a saved one with nothing.
    if (row.condition == null) delete row.condition;

    // 1. SELECT by (tenant_id, sku) first
    const existing = await this._rest(
      `products?tenant_id=eq.${tenantId}&sku=eq.${encodeURIComponent(product.sku)}&select=id&limit=1`,
      { method: "GET" }
    );

    const exists = Array.isArray(existing) && existing.length > 0;
    const existingId = exists ? existing[0].id : null;

    if (dryRun) {
      return {
        action: exists ? "updated" : "created",
        product_id: existingId || "dry-run-new",
      };
    }

    if (exists) {
      // 2. Row exists -> UPDATE by id
      await this._rest(
        `products?id=eq.${existingId}`,
        {
          method: "PATCH",
          headers: {
            Prefer: "return=representation",
          },
          body: JSON.stringify(row),
        }
      );

      return {
        action: "updated",
        product_id: existingId,
      };
    } else {
      // 3. Row doesn't exist -> INSERT
      const insertResult = await this._rest(
        "products",
        {
          method: "POST",
          headers: {
            Prefer: "return=representation",
          },
          body: JSON.stringify(row),
        }
      );

      const createdRow = Array.isArray(insertResult) ? insertResult[0] : insertResult;
      return {
        action: "created",
        product_id: createdRow?.id,
      };
    }
  }

  /**
   * Link or create a marketplace_listings entry for an eBay product.
   * Best-effort: failures logged as warning and never break product sync.
   * Zero on_conflict used anywhere.
   *
   * @private
   * @param {string} tenantId - Tenant ID
   * @param {string} sku - Product SKU
   * @param {string} marketplace - Marketplace name (e.g., "ebay")
   */
  async _linkToMarketplace(tenantId, sku, marketplace) {
    try {
      // Fetch the product to get its ID
      const products = await this._rest(
        `products?tenant_id=eq.${tenantId}&sku=eq.${encodeURIComponent(sku)}&select=id&limit=1`
      );

      if (!products || !products.length) {
        return;
      }

      const productId = products[0].id;

      // Fetch the marketplace account row for eBay
      const accounts = await this._rest(
        `marketplace_accounts?tenant_id=eq.${tenantId}&marketplace=eq.${marketplace}&account_label=eq.default&select=id&limit=1`
      );

      if (!accounts || !accounts.length) {
        return;
      }

      const accountId = accounts[0].id;

      const listingRow = {
        tenant_id: tenantId,
        product_id: productId,
        account_id: accountId,
        marketplace,
        status: "active",
        last_synced_at: new Date().toISOString(),
      };

      // SELECT by (product_id, account_id) first
      const existing = await this._rest(
        `marketplace_listings?product_id=eq.${productId}&account_id=eq.${accountId}&select=id&limit=1`,
        { method: "GET" }
      );

      if (existing && existing.length > 0) {
        await this._rest(
          `marketplace_listings?id=eq.${existing[0].id}`,
          {
            method: "PATCH",
            body: JSON.stringify(listingRow),
          }
        );
      } else {
        await this._rest(
          "marketplace_listings",
          {
            method: "POST",
            body: JSON.stringify(listingRow),
          }
        );
      }
    } catch (err) {
      console.warn(`[InventorySyncService] Best-effort marketplace link skipped for ${sku}:`, err.message);
    }
  }

  /**
   * Record a sync run in sync_logs for the audit trail and the dashboard.
   * Writes tenant_id (required by migration 0014), the site, what started the
   * run, and the item counts. Best-effort: a logging failure is warned about
   * and never breaks the sync itself.
   *
   * @param {string} tenantId - Tenant ID (required; rows are tenant-scoped)
   * @param {object} syncResult - { created, updated, errors, conflicts, itemsSeen? }
   * @param {object} [meta] - { marketplace, trigger, startedAt, status?, runId? }
   * @returns {Promise<object|null>} sync_logs row or null
   */
  async recordSyncLog(tenantId, syncResult, meta = {}) {
    try {
      const runId = meta?.runId && typeof meta.runId === "string" && meta.runId.length === 36
        ? meta.runId
        : crypto.randomUUID();
      const errors = syncResult.errors || [];
      const created = syncResult.created || 0;
      const updated = syncResult.updated || 0;
      const status = meta.status || (errors.length > 0 ? "partial" : "success");

      const row = {
        run_id: runId,
        tenant_id: tenantId,
        marketplace: meta.marketplace || null,
        trigger_source: meta.trigger || "manual",
        started_at: meta?.startedAt || new Date().toISOString(),
        finished_at: new Date().toISOString(),
        status,
        items_seen: syncResult.itemsSeen ?? created + updated + errors.length,
        items_upserted: created + updated,
        items_created: created,
        items_updated: updated,
        items_skipped: syncResult.skipped || 0,
        conflicts: syncResult.conflicts || [],
        errors,
        // Retry bookkeeping: which try this run was (1 = first). Shown in the app.
        metadata: meta.attempt ? { attempt: meta.attempt } : {},
      };

      const result = await this._rest("sync_logs", {
        method: "POST",
        headers: {
          Prefer: "return=representation",
        },
        body: JSON.stringify(row),
      });

      return Array.isArray(result) ? result[0] : result;
    } catch (err) {
      console.warn("[InventorySyncService] Best-effort recordSyncLog failed:", err.message);
      return null;
    }
  }

  /**
   * Record a run that failed before it could write anything, so the dashboard
   * shows the failure and its time instead of an older "success".
   */
  async recordFailedSync(tenantId, { marketplace, trigger, startedAt, error, attempt }) {
    return this.recordSyncLog(
      tenantId,
      { created: 0, updated: 0, itemsSeen: 0, errors: [{ error: String(error || "Sync failed").slice(0, 300) }] },
      { marketplace, trigger, startedAt, status: "failed", attempt },
    );
  }

  /**
   * Get the last sync status for a tenant (time, counts, success/failure).
   * Best-effort: wrapped in try/catch and adapts to sync_logs schema.
   *
   * @param {string} tenantId - Tenant ID
   * @returns {Promise<object|null>} Last sync log entry or null
   */
  async getLastSyncStatus(tenantId) {
    try {
      const result = await this._rest(
        `sync_logs?tenant_id=eq.${encodeURIComponent(tenantId)}&order=started_at.desc&limit=1`,
        { method: "GET" }
      );
      return result && result.length ? result[0] : null;
    } catch (err) {
      console.warn("[InventorySyncService] Best-effort getLastSyncStatus failed:", err.message);
      return null;
    }
  }

  /**
   * Get recent sync history for a tenant.
   * Best-effort: wrapped in try/catch and adapts to sync_logs schema.
   *
   * @param {string} tenantId - Tenant ID
   * @param {number} [limit=50] - Max records to return
   * @returns {Promise<Array>} sync_logs entries
   */
  async getSyncHistory(tenantId, limit = 50) {
    try {
      const result = await this._rest(
        `sync_logs?tenant_id=eq.${encodeURIComponent(tenantId)}&order=started_at.desc&limit=${Number(limit) || 50}`,
        { method: "GET" }
      );
      return result || [];
    } catch (err) {
      console.warn("[InventorySyncService] Best-effort getSyncHistory failed:", err.message);
      return [];
    }
  }

  /**
   * Get inventory counts by marketplace for a tenant.
   *
   * @param {string} tenantId - Tenant ID
   * @returns {Promise<object>} {ebay: count, etsy: count, ...}
   */
  async getInventoryCountsByMarketplace(tenantId) {
    try {
      const result = await this._rest(
        `marketplace_listings?tenant_id=eq.${tenantId}&select=marketplace,product_id&status=eq.active`,
        { method: "GET" }
      );

      const counts = {};
      for (const listing of result || []) {
        counts[listing.marketplace] = (counts[listing.marketplace] || 0) + 1;
      }

      return counts;
    } catch (err) {
      console.warn("[InventorySyncService] Best-effort getInventoryCountsByMarketplace failed:", err.message);
      return {};
    }
  }

  /**
   * Get total product count for a tenant.
   *
   * @param {string} tenantId - Tenant ID
   * @returns {Promise<number>}
   */
  async getProductCount(tenantId) {
    try {
      const result = await this._rest(
        `products?tenant_id=eq.${tenantId}&select=id&limit=1&offset=0`,
        {
          method: "GET",
          headers: { Prefer: "count=exact" },
        }
      );

      return result ? result.length : 0;
    } catch (err) {
      console.warn("[InventorySyncService] Best-effort getProductCount failed:", err.message);
      return 0;
    }
  }
}

/**
 * The one eBay sync run used by both /api/inventory/sync-ebay and the Setup
 * Guide's first sync, and by the scheduler. Routes handle auth, the trial gate
 * and the response; this does the fetch, merge and audit log. A failed run is
 * recorded too (unless dryRun). Throws an Error with statusCode 502 and
 * `detail` when eBay or the database fails.
 *
 * @param {object} args - { tenantId, userId, trigger, dryRun, deps? }
 *   deps (tests only): { fetcher, syncService }
 */
async function runEbayInventorySync({ tenantId, userId, trigger = "manual", dryRun = false, attempt = 1, deps = {} }) {
  const { EbayInventoryFetcher } = require("./ebayInventoryFetcher");
  const fetcher = deps.fetcher || new EbayInventoryFetcher();
  const syncService = deps.syncService || new InventorySyncService();
  const startedAt = new Date().toISOString();

  const fail = async (error, detail, cause) => {
    if (!dryRun) {
      await syncService.recordFailedSync(tenantId, { marketplace: "ebay", trigger, startedAt, error: detail, attempt });
    }
    throw syncFailure(error, detail, cause);
  };

  let ebayProducts;
  try {
    ebayProducts = await fetcher.fetchAllListings(tenantId, { limit: 100, details: true });
  } catch (err) {
    console.error("[ebay sync] Failed to fetch eBay inventory:", err.message);
    return fail("Failed to fetch eBay inventory", err.message, err);
  }

  let syncResult;
  try {
    syncResult = await syncService.syncEbayProducts(tenantId, ebayProducts, { dryRun });
  } catch (err) {
    console.error("[ebay sync] Failed to sync products to database:", err.message);
    return fail("Failed to sync products to database", err.message, err);
  }

  // Audit log is skipped for dry runs, which must not write anything at all.
  if (!dryRun) {
    await syncService.recordSyncLog(tenantId, syncResult, { marketplace: "ebay", trigger, startedAt });
  }

  // EBAY FIRST step 2: for every NEW listing this run picked up, report
  // which other connected sites got it and which did not (and why), and save
  // that report on the new_ebay_listings row. Best-effort via the service's
  // own REST path when present; deps.newListingRestCall may override in tests.
  const newListings = Array.isArray(syncResult.newListings) ? syncResult.newListings : [];
  if (!dryRun && newListings.length) {
    const restCall = deps.newListingRestCall
      || (typeof syncService._rest === "function" ? (p, o) => syncService._rest(p.replace(/^\//, ""), o) : null);
    try {
      const { assessCarryOver, saveCarryOverReport } = require("./newEbayListings");
      if (restCall) {
        for (const item of newListings) {
          item.carryOver = await assessCarryOver({ tenantId, productId: item.productId || null, sku: item.sku, restCall });
          await saveCarryOverReport({ tenantId, sku: item.sku, report: item.carryOver, restCall });
        }
      }
    } catch (err) {
      console.warn("[ebay sync] Carry-over check skipped:", err.message);
    }
    // EBAY FIRST step 3: ONE waiting video draft per new listing (real eBay
    // photos + price, tracked link; stock commercial when a saved style
    // matches its category, else the plain item video). It only waits for
    // Josh's Approve in /video-drafts — nothing posts from here.
    try {
      const { createWaitingVideoDrafts } = require("./newEbayListings");
      const vd = deps.videoDraftDeps || {};
      await createWaitingVideoDrafts({
        tenantId,
        ownerUserId: userId || null,
        newListings,
        restCall: restCall || undefined,
        createDraftFn: vd.createDraftFn || null,
        listStylesFn: vd.listStylesFn || null,
        detectCategoryFn: vd.detectCategoryFn || null,
      });
    } catch (err) {
      console.warn("[ebay sync] Waiting video drafts skipped:", err.message);
    }
  }

  return {
    itemsSeen: ebayProducts.length,
    created: syncResult.created || 0,
    updated: syncResult.updated || 0,
    errors: syncResult.errors || [],
    newListings,
    newListingsCount: newListings.length,
    syncResult,
    trigger,
    dryRun,
    userId: userId || null,
  };
}

/**
 * Shopify inbound sync: copies the store's products into the inventory table,
 * matched on SKU. Shared by /api/inventory/sync-shopify and the scheduler.
 * Imported products mirror what is already live in the store, so they are
 * marked published, as the route always did.
 *
 * @param {object} args - { tenantId, userId, trigger, deps? }
 *   deps (tests only): { connector, restCall }
 */
async function runShopifyInventorySync({ tenantId, userId, trigger = "manual", attempt = 1, deps = {} }) {
  const { ShopifyConnector } = require("./channels/apiConnectors");
  const connector = deps.connector || new ShopifyConnector();
  const restCall = deps.restCall || defaultRestCall;
  const syncService = deps.syncService || new InventorySyncService();
  const startedAt = new Date().toISOString();

  let shopifyProducts;
  try {
    shopifyProducts = await connector.fetchProducts(tenantId);
  } catch (err) {
    console.error("[shopify sync] Failed to fetch Shopify products:", err.message);
    await syncService.recordFailedSync(tenantId, { marketplace: "shopify", trigger, startedAt, error: err.message, attempt });
    throw syncFailure("Failed to fetch Shopify products", err.message);
  }

  if (shopifyProducts.length === 0) {
    return { itemsSeen: 0, created: 0, updated: 0, skipped: 0, errors: 0, empty: true, userId: userId || null };
  }

  let created = 0;
  let updated = 0;
  const errorList = [];
  const tenantFilter = `tenant_id=eq.${encodeURIComponent(tenantId)}`;

  for (const product of shopifyProducts) {
    try {
      const row = {
        tenant_id: tenantId,
        sku: product.sku,
        title: product.title,
        description: product.description,
        price: product.price,
        quantity: product.quantity,
        image_url: product.image_url,
        condition: product.condition,
        status: product.quantity > 0 ? "active" : "out_of_stock",
        source: "shopify",
        shopify_product_id: product.shopify_product_id,
        shopify_variant_id: product.shopify_variant_id,
        published: true,
      };
      const skuFilter = `sku=eq.${encodeURIComponent(product.sku)}`;
      const existing = await restCall(`/products?${tenantFilter}&${skuFilter}&select=id`, { method: "GET" });
      if (existing && existing.length > 0) {
        await restCall(`/products?${tenantFilter}&${skuFilter}`, { method: "PATCH", body: JSON.stringify(row) });
        updated++;
      } else {
        await restCall("/products", { method: "POST", headers: { Prefer: "resolution=merge-duplicates" }, body: JSON.stringify(row) });
        created++;
      }
    } catch (err) {
      console.error(`[shopify sync] Error syncing SKU ${product.sku}:`, err.message);
      errorList.push({ sku: product.sku, error: "Failed to sync this SKU" });
    }
  }

  await syncService.recordSyncLog(
    tenantId,
    { created, updated, skipped: 0, errors: errorList, itemsSeen: shopifyProducts.length },
    { marketplace: "shopify", trigger, startedAt },
  );

  return {
    itemsSeen: shopifyProducts.length,
    created,
    updated,
    skipped: 0,
    errors: errorList.length,
    empty: false,
    userId: userId || null,
  };
}

/**
 * Whatnot's scheduled stock pass is deliberately last among inbound sources:
 * eBay and Shopify can report a sale first, then Whatnot orders are applied
 * idempotently to the tenant inventory and the resulting exact counts are
 * pushed back to linked listings on all three supported stock-sync sites.
 */
async function runWhatnotInventorySync({ tenantId, userId, trigger = "scheduled", attempt = 1, deps = {} }) {
  const env = deps.env || process.env;
  if (env.WHATNOT_TENANT_INVENTORY_SYNC_ENABLED !== "true") {
    return { skipped: "disabled_by_default", itemsSeen: 0, ordersSeen: 0, ordersApplied: 0, duplicateOrders: 0, itemsSold: 0, whatnotUpdated: 0, otherSitesUpdated: 0, reconciledShows: 0, errors: 0, userId: userId || null, attempt };
  }
  const { WhatnotConnector, orderIsSale } = require("./channels/WhatnotConnector");
  const { EbayConnector, ShopifyConnector } = require("./channels/apiConnectors");
  const connector = deps.connector || new WhatnotConnector();
  const ebay = deps.ebay || new EbayConnector();
  const shopify = deps.shopify || new ShopifyConnector();
  const restCall = deps.restCall || defaultRestCall;
  const stateRows = await restCall(`/whatnot_order_sync_state?select=baseline_at,last_seen_at&tenant_id=eq.${encodeURIComponent(tenantId)}&limit=1`, { method: "GET" });
  let watermark = stateRows?.[0]?.last_seen_at || null;
  let baselineAt = stateRows?.[0]?.baseline_at || null;
  let orders = [];
  if (!watermark || !baselineAt) {
    // Establish a baseline rather than replaying a seller's historical Whatnot
    // order book into current on-hand stock on first connect.
    const baseline = new Date().toISOString();
    await restCall("/rpc/advance_whatnot_order_sync_state", { method: "POST", body: JSON.stringify({ p_tenant_id: tenantId, p_seen_at: baseline }) });
    watermark = baseline;
    baselineAt = baseline;
  } else {
    const overlap = new Date(Math.max(Date.parse(baselineAt), Date.parse(watermark) - 7 * 86400000)).toISOString();
    orders = await connector.importOrders({ tenantId, maxPages: 50, pageSize: 50, since: overlap });
  }
  let newOrders = 0;
  let duplicates = 0;
  let appliedItems = 0;
  let newestSeenAt = Date.parse(watermark) || Date.now();
  for (const order of orders) {
    const createdMs = Date.parse(order.createdAt || "");
    if (Number.isFinite(createdMs)) newestSeenAt = Math.max(newestSeenAt, createdMs);
    if (!orderIsSale(order) || !(Number(order.total) > 0)) continue;
    const applied = await restCall("/rpc/apply_whatnot_order_inventory", {
      method: "POST",
      body: JSON.stringify({ p_tenant_id: tenantId, p_order: order }),
    });
    if (applied?.applied) { newOrders += 1; appliedItems += Number(applied.itemsRecorded) || 0; }
    else if (applied?.reason === "duplicate_order") duplicates += 1;
  }
  if (newestSeenAt > (Date.parse(watermark) || 0)) {
    await restCall("/rpc/advance_whatnot_order_sync_state", {
      method: "POST",
      body: JSON.stringify({ p_tenant_id: tenantId, p_seen_at: new Date(newestSeenAt).toISOString() }),
    });
  }

  const products = await restCall(`/products?select=sku,quantity,updated_at,shopify_variant_id&tenant_id=eq.${encodeURIComponent(tenantId)}&order=sku.asc&limit=5000`, { method: "GET" }) || [];
  const links = await restCall(`/whatnot_product_links?select=sku,whatnot_product_id,whatnot_variant_id&tenant_id=eq.${encodeURIComponent(tenantId)}&limit=5000`, { method: "GET" }) || [];
  const productBySku = new Map(products.filter((product) => product.sku).map((product) => [String(product.sku), product]));
  const availableQuantity = (product) => {
    if (!product || product.quantity == null || product.quantity === "") return null;
    const quantity = Number(product.quantity);
    return Number.isFinite(quantity) && quantity >= 0 ? Math.floor(quantity) : null;
  };
  const linkedInventory = links.flatMap((link) => {
    const product = productBySku.get(String(link.sku));
    const quantity = availableQuantity(product);
    if (quantity == null) return [];
    return [{ sku: String(link.sku), variantId: String(link.whatnot_variant_id), quantity, key: `${tenantId}:${link.sku}:${quantity}:${product.updated_at || "stock-pass"}` }];
  });
  let whatnotUpdated = 0;
  const updateErrors = [];
  if (linkedInventory.length) {
    const result = await connector.setInventory(linkedInventory, { tenantId });
    const entries = result?.results || [];
    whatnotUpdated = Number(entries.filter((entry) => entry.status === "applied" || entry.status === "unchanged").length) || 0;
    for (const entry of entries) {
      if (!["applied", "unchanged"].includes(entry.status)) {
        const link = linkedInventory.find((item) => item.variantId === String(entry.variant_id));
        updateErrors.push({ site: "whatnot", sku: String(link?.sku || "") });
      }
    }
    if (entries.length !== linkedInventory.length) updateErrors.push({ site: "whatnot", sku: "" });
  }

  const connectionRows = await restCall(`/tenant_marketplace_connections?select=marketplace,environment&tenant_id=eq.${encodeURIComponent(tenantId)}&marketplace=in.(ebay,shopify)&limit=20`, { method: "GET" }).catch(() => []);
  const connected = new Set((connectionRows || []).filter((row) => row.environment === "production").map((row) => row.marketplace));
  let otherSitesUpdated = 0;
  for (const product of products) {
    const quantity = availableQuantity(product);
    if (quantity == null) continue;
    if (connected.has("ebay") && product.sku) {
      try {
        const result = await ebay.updateInventoryQuantityForSku(tenantId, product.sku, quantity);
        if (!result?.skipped) otherSitesUpdated += 1;
      } catch {
        updateErrors.push({ site: "ebay", sku: String(product.sku) });
      }
    }
    if (connected.has("shopify") && product.shopify_variant_id) {
      try {
        const result = await shopify.updateVariantQuantity(tenantId, product.shopify_variant_id, quantity);
        if (!result?.skipped) otherSitesUpdated += 1;
      } catch {
        updateErrors.push({ site: "shopify", sku: String(product.sku || "") });
      }
    }
  }

  // Once Whatnot reports a prepared show ended, exact stock has already been
  // pushed to Whatnot/eBay/Shopify above. Mark the run reconciled only when
  // these writes succeeded, so the normal scheduled pass safely retries.
  const prepared = await restCall(`/whatnot_show_prep_runs?select=id,show_id&tenant_id=eq.${encodeURIComponent(tenantId)}&state=eq.prepared&show_id=not.is.null&limit=100`, { method: "GET" }).catch(() => []);
  const reconciledShows = [];
  if (!updateErrors.length) {
    for (const run of prepared || []) {
      try {
        const show = await connector.getShow(run.show_id, { tenantId });
        if (!["ended", "stopped", "cancelled"].includes(String(show?.status || "").toLowerCase())) continue;
        await restCall(`/whatnot_show_prep_runs?id=eq.${encodeURIComponent(run.id)}&tenant_id=eq.${encodeURIComponent(tenantId)}`, {
          method: "PATCH", body: JSON.stringify({ state: "reconciled", reconciled_at: new Date().toISOString() }),
        });
        reconciledShows.push(run.id);
      } catch {
        // Keep the show prepared; the next scheduled pass retries it.
      }
    }
  }

  await (deps.syncService || new InventorySyncService()).recordSyncLog(
    tenantId,
    { itemsSeen: products.length, created: 0, updated: whatnotUpdated + otherSitesUpdated, skipped: duplicates, errors: updateErrors, ordersApplied: newOrders, itemsSold: appliedItems },
    { marketplace: "whatnot", trigger, startedAt: new Date().toISOString() },
  );
  return { itemsSeen: products.length, ordersSeen: orders.length, ordersApplied: newOrders, duplicateOrders: duplicates, itemsSold: appliedItems, whatnotUpdated, otherSitesUpdated, reconciledShows: reconciledShows.length, errors: updateErrors.length, userId: userId || null, attempt };
}

async function defaultRestCall(path, options = {}) {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Supabase not configured");
  const res = await fetch(`${url}/rest/v1${path}`, {
    ...options,
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
      ...(options.headers || {}),
    },
  });
  if (!res.ok) throw new Error(`Supabase ${options.method || "GET"} ${path.split("?")[0]} (HTTP ${res.status})`);
  return res.status === 204 ? null : res.json();
}

function syncFailure(error, detail, cause) {
  const err = new Error(error);
  err.statusCode = 502;
  err.detail = detail;
  // Carry the connection state so retry logic knows a dead login is not worth retrying.
  if (cause && cause.connectionState) err.connectionState = cause.connectionState;
  return err;
}

/** Parses a JSON column that may arrive as text. Returns null when it cannot. */
function parseJsonColumn(value) {
  if (typeof value !== "string") return value ?? null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

/**
 * What the dashboard shows for one sync_logs row: which try it was (1 = first) and the
 * first error text it recorded. Missing metadata counts as the first try.
 */
function describeSyncRun(log) {
  if (!log) return { attempt: null, lastError: null };
  const metadata = parseJsonColumn(log.metadata) || {};
  const attempt = Number.isInteger(metadata.attempt) && metadata.attempt > 0 ? metadata.attempt : 1;
  const errors = parseJsonColumn(log.errors);
  const first = Array.isArray(errors) && errors.length ? errors[0] : null;
  const text = first ? (typeof first === "string" ? first : first.error || first.message || null) : null;
  return { attempt, lastError: text ? String(text).slice(0, 300) : null };
}

module.exports = { InventorySyncService, runEbayInventorySync, runShopifyInventorySync, runWhatnotInventorySync, describeSyncRun };

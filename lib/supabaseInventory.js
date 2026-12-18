// lib/supabaseInventory.js
// Server-side bridge from Boss Listers MVP to the shared Empire OS
// inventory database (Supabase Postgres `products` table) — the same
// table the eBay sync writes and the website storefront reads.
//
// SERVER-SIDE ONLY: uses SUPABASE_SERVICE_ROLE_KEY, which bypasses RLS.
// Must only ever be imported from pages/api/* (Next.js API routes run on
// the server). Never import from a page/component.

const { ensurePublicUrl } = require("./supabaseStorage");

const SUPABASE_URL = process.env.SUPABASE_URL;
const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

function assertConfigured() {
  if (!SUPABASE_URL || !SERVICE_ROLE_KEY) {
    const err = new Error(
      "Supabase not configured: set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (server-side env only)"
    );
    err.statusCode = 503;
    throw err;
  }
}

// Upstream detail (Supabase error bodies) is logged server-side only and never
// placed in err.message, because route handlers return err.message to clients.
async function rest(path, options = {}) {
  assertConfigured();
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    ...options,
    headers: {
      apikey: SERVICE_ROLE_KEY,
      Authorization: `Bearer ${SERVICE_ROLE_KEY}`,
      "Content-Type": "application/json",
      ...(options.headers || {}),
    },
  });
  if (!res.ok) {
    const detail = await res.text();
    console.error(
      `[supabaseInventory] ${options.method || "GET"} ${path.split("?")[0]} failed (${res.status}): ${detail}`
    );
    const err = new Error("Database request failed");
    err.statusCode = 502;
    try {
      err.pgCode = JSON.parse(detail).code;
    } catch {
      // non-JSON error body
    }
    throw err;
  }
  return res.status === 204 ? null : res.json();
}

/** Every query in this module is tenant-scoped; refuse to run without one. */
function requireTenantId(tenantId) {
  if (!tenantId || typeof tenantId !== "string") {
    const err = new Error("tenantId is required");
    err.statusCode = 403;
    throw err;
  }
  return encodeURIComponent(tenantId);
}

/**
 * Tenant-scoped product upsert keyed on (tenant_id, sku).
 *
 * products.sku is still globally UNIQUE in the database (0007 only moved the
 * slug constraint per-tenant), so `on_conflict=sku` would let one tenant
 * overwrite another tenant's row. Instead: look the row up inside the tenant,
 * PATCH it if found, else INSERT with the tenant_id forced from the session.
 * A SKU already owned by a different tenant fails with 409 (no detail leaked).
 * Recommended migration: unique (tenant_id, sku) — see report.
 */
async function upsertTenantProduct(tenantId, row) {
  const t = requireTenantId(tenantId);
  const sku = encodeURIComponent(row.sku);
  const returnRep = { Prefer: "return=representation" };
  const { tenant_id: _ignored, ...fields } = row; // never trust a caller-supplied tenant_id

  const patchExisting = async () => {
    const existing = await rest(`products?select=id&sku=eq.${sku}&tenant_id=eq.${t}&limit=1`);
    if (!existing.length) return null;
    return rest(`products?sku=eq.${sku}&tenant_id=eq.${t}`, {
      method: "PATCH",
      headers: returnRep,
      body: JSON.stringify(fields),
    });
  };

  const updated = await patchExisting();
  if (updated) return updated;
  try {
    return await rest("products", {
      method: "POST",
      headers: returnRep,
      body: JSON.stringify({ ...fields, tenant_id: tenantId }),
    });
  } catch (err) {
    if (err.pgCode !== "23505") throw err;
    // Lost a race with a concurrent insert in our own tenant, or the SKU
    // belongs to another tenant.
    const raced = await patchExisting();
    if (raced) return raced;
    const conflict = new Error("That SKU is already in use");
    conflict.statusCode = 409;
    throw conflict;
  }
}

/**
 * Publishes a generated listing into the tenant's inventory as a manual
 * (non-eBay) product. Idempotent on (tenant, SKU). Items later claimed by the
 * eBay sync (source flips to "ebay") become read-only from this app's side.
 *
 * options.published defaults to true (existing manual-add behaviour). The
 * photo-to-listing flow passes false, so a draft or a test run is never
 * marked published; setProductPublished() flips it after a real live post.
 */
async function publishToInventory(listing, tenantId, options = {}) {
  requireTenantId(tenantId);
  const { sku, title, description, price, quantity, imageUrl, condition } = listing || {};
  if (!sku || !title || typeof price !== "number") {
    const err = new Error("publishToInventory requires sku, title, and numeric price");
    err.statusCode = 400;
    throw err;
  }
  const resolvedImageUrl = await ensurePublicUrl(imageUrl);
  const row = {
    sku,
    title,
    description: description || null,
    price,
    quantity: Number.isInteger(quantity) ? quantity : 1,
    image_url: resolvedImageUrl || null,
    condition: condition || null,
    status: "active",
    source: "manual",
    published: options.published === false ? false : true,
  };
  return upsertTenantProduct(tenantId, row);
}

/** Sets published on one of the tenant's own products. Tenant-scoped. */
async function setProductPublished(tenantId, sku, published) {
  const t = requireTenantId(tenantId);
  if (!sku) {
    const err = new Error("sku is required");
    err.statusCode = 400;
    throw err;
  }
  return rest(`products?sku=eq.${encodeURIComponent(sku)}&tenant_id=eq.${t}`, {
    method: "PATCH",
    headers: { Prefer: "return=representation" },
    body: JSON.stringify({ published: Boolean(published) }),
  });
}

/** Lists the tenant's inventory products (both eBay-synced and manual). */
async function listInventory(tenantId) {
  const t = requireTenantId(tenantId);
  return rest(
    `products?select=sku,title,price,quantity,status,source,ebay_listing_id,slug,updated_at&tenant_id=eq.${t}&order=updated_at.desc&limit=200`
  );
}

/** Lists the tenant's channel connection rows (metadata only — table holds no secrets). */
async function listChannelAccounts(tenantId) {
  const t = requireTenantId(tenantId);
  return rest(
    `marketplace_accounts?select=marketplace,account_label,environment,status,connection_mode,last_sync_at,last_error&tenant_id=eq.${t}&order=marketplace.asc`
  );
}

/**
 * Finds this tenant's manual channel row for a marketplace, creating it on
 * first use (the 0004 seed rows only exist for the default tenant).
 */
async function ensureChannelAccount(tenantId, marketplace, { label = "manual", mode = "manual" } = {}) {
  const t = requireTenantId(tenantId);
  const m = encodeURIComponent(marketplace);
  const accountLabel = encodeURIComponent(label);
  const lookup = () =>
    rest(`marketplace_accounts?select=id&marketplace=eq.${m}&account_label=eq.${accountLabel}&tenant_id=eq.${t}&limit=1`);
  const found = await lookup();
  if (found.length) return found[0];
  try {
    const created = await rest("marketplace_accounts", {
      method: "POST",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify({
        tenant_id: tenantId,
        marketplace,
        account_label: label,
        environment: "production",
        status: "disconnected",
        connection_mode: mode,
      }),
    });
    return created[0];
  } catch (err) {
    const retry = await lookup().catch(() => []);
    if (retry.length) return retry[0];
    throw err;
  }
}

function ensureManualAccount(tenantId, marketplace) {
  return ensureChannelAccount(tenantId, marketplace, { label: "manual", mode: "manual" });
}

/**
 * Records a manual-listing lifecycle change (Ready to Post / Posted / Sold /
 * Ended) in marketplace_listings. Idempotent per (product, account):
 * repeats update the same row instead of duplicating it. Tenant-scoped:
 * both the product and the channel account must belong to `tenantId`.
 */
async function upsertManualListing({ tenantId, sku, marketplace, status, listingUrl, listingId, notes }) {
  const t = requireTenantId(tenantId);
  const allowed = ["draft", "ready_to_post", "posted", "sold", "ended"];
  if (!allowed.includes(status)) {
    const err = new Error(`status must be one of: ${allowed.join(", ")}`);
    err.statusCode = 400;
    throw err;
  }
  const products = await rest(`products?select=id&sku=eq.${encodeURIComponent(sku)}&tenant_id=eq.${t}&limit=1`);
  if (!products.length) {
    const err = new Error(`Unknown SKU: ${sku}`);
    err.statusCode = 404;
    throw err;
  }
  const account = await ensureManualAccount(tenantId, marketplace);
  if (!account) {
    const err = new Error(`No manual channel available for: ${marketplace}`);
    err.statusCode = 404;
    throw err;
  }
  const row = {
    tenant_id: tenantId,
    product_id: products[0].id,
    account_id: account.id,
    marketplace,
    status,
    listing_id: listingId || null,
    listing_url: listingUrl || null,
    posted_at: status === "posted" ? new Date().toISOString() : undefined,
    sold_at: status === "sold" ? new Date().toISOString() : undefined,
    notes: notes || undefined,
  };
  Object.keys(row).forEach((k) => row[k] === undefined && delete row[k]);
  return rest("marketplace_listings?on_conflict=product_id,account_id", {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates,return=representation" },
    body: JSON.stringify(row),
  });
}

/**
 * Syncs a product to Facebook Marketplace. Posts the listing via the
 * FacebookConnector and records it in marketplace_listings.
 *
 * @param {object} product - { sku, title, description, price, condition, image_url }
 * @param {object} [options] - { dryRun, confirm }
 * @param {string} [tenantId] - owning tenant (defaults to product.tenant_id)
 * @returns {Promise<object>} The created marketplace listing record
 */
async function syncToFacebook(product, options = {}, tenantId = product && product.tenant_id) {
  const { FacebookConnector } = require("./channels/apiConnectors");
  const connector = new FacebookConnector();

  if (!product || !product.sku || !product.title) {
    const err = new Error("syncToFacebook requires product with sku and title");
    err.statusCode = 400;
    throw err;
  }

  // Transform product to Facebook format
  const publicImageUrl = await ensurePublicUrl(product.image_url);
  const facebookProduct = {
    title: product.title,
    description: product.description || "Item in excellent condition. See photos for details.",
    price: product.price || 0,
    sku: product.sku,
    condition: product.condition || "used",
    images: publicImageUrl ? [publicImageUrl] : [],
    category: "Other",
  };

  // Create listing on Facebook (via connector → Python bridge)
  let result;
  try {
    result = await connector.createListing(facebookProduct, options);
  } catch (err) {
    console.error("[syncToFacebook]", err.code, err.message);
    throw err;
  }

  // Record in marketplace_listings table
  const listingId = result.listing_id || result.detail?.listing_id;
  const listing_url = result.listing_url || `https://www.facebook.com/marketplace/item/${listingId}`;

  return upsertManualListing({
    tenantId,
    sku: product.sku,
    marketplace: "facebook",
    status: "posted",
    listingId,
    listingUrl: listing_url,
    notes: `Synced at ${new Date().toISOString()}`,
  });
}

/**
 * Syncs a product to Instagram Shop. Posts the listing via the
 * InstagramConnector and records it in marketplace_listings.
 *
 * @param {object} product - { sku, title, description, price, condition, image_url }
 * @param {object} [options] - { dryRun, confirm }
 * @param {string} [tenantId] - owning tenant (defaults to product.tenant_id)
 * @returns {Promise<object>} The created marketplace listing record
 */
async function syncToInstagram(product, options = {}, tenantId = product && product.tenant_id) {
  const { InstagramConnector } = require("./channels/apiConnectors");
  const connector = new InstagramConnector();

  if (!product || !product.sku || !product.title) {
    const err = new Error("syncToInstagram requires product with sku and title");
    err.statusCode = 400;
    throw err;
  }

  // Transform product to Instagram format (same as Facebook for now)
  const publicImageUrl = await ensurePublicUrl(product.image_url);
  const instagramProduct = {
    title: product.title,
    description: product.description || "Item in excellent condition. See photos for details.",
    price: product.price || 0,
    sku: product.sku,
    condition: product.condition || "used",
    images: publicImageUrl ? [publicImageUrl] : [],
    category: "Other",
  };

  // Create listing on Instagram (via connector → Python bridge)
  let result;
  try {
    result = await connector.createListing(instagramProduct, options);
  } catch (err) {
    console.error("[syncToInstagram]", err.code, err.message);
    throw err;
  }

  // Record in marketplace_listings table
  const listingId = result.listing_id || result.detail?.listing_id;
  const listing_url = result.listing_url || `https://instagram.com/shop/${listingId}`;

  return upsertManualListing({
    tenantId,
    sku: product.sku,
    marketplace: "instagram",
    status: "posted",
    listingId,
    listingUrl: listing_url,
    notes: `Synced at ${new Date().toISOString()}`,
  });
}

// ---------------------------------------------------------------------------
// Post checker records. One marketplace_listings row per product per channel
// account; API posts use account label "api". Every call is tenant-scoped.
// ---------------------------------------------------------------------------

/** Lists the tenant's recorded posts, newest first (optionally one SKU). */
async function listPostRecords(tenantId, { sku } = {}) {
  const t = requireTenantId(tenantId);
  const skuFilter = sku ? `&products.sku=eq.${encodeURIComponent(sku)}` : "";
  return rest(
    `marketplace_listings?select=id,marketplace,listing_id,listing_url,status,video_url,post_error,check_state,check_detail,video_state,checked_at,updated_at,products!inner(sku,title)&tenant_id=eq.${t}${skuFilter}&order=updated_at.desc&limit=500`
  ).then((rows) =>
    (rows || []).map((row) => ({
      id: row.id,
      marketplace: row.marketplace,
      listing_id: row.listing_id,
      listing_url: row.listing_url,
      status: row.status,
      video_url: row.video_url,
      post_error: row.post_error,
      check_state: row.check_state,
      check_detail: row.check_detail,
      video_state: row.video_state,
      checked_at: row.checked_at,
      sku: row.products && row.products.sku,
      title: row.products && row.products.title,
    }))
  );
}

/** Records the outcome of one live post. A failed post is stored as status error. */
async function recordPostOutcome({ tenantId, sku, marketplace, result, videoUrl }) {
  const t = requireTenantId(tenantId);
  const products = await rest(`products?select=id&sku=eq.${encodeURIComponent(sku)}&tenant_id=eq.${t}&limit=1`);
  if (!products.length) {
    const err = new Error(`Unknown SKU: ${sku}`);
    err.statusCode = 404;
    throw err;
  }
  const account = await ensureChannelAccount(tenantId, marketplace, { label: "api", mode: "api" });
  const ok = Boolean(result && result.success);
  const now = new Date().toISOString();
  const row = {
    tenant_id: tenantId,
    product_id: products[0].id,
    account_id: account.id,
    marketplace,
    status: ok ? "posted" : "error",
    listing_id: ok ? result.listingId || null : null,
    listing_url: ok ? result.url || null : null,
    posted_at: ok ? now : undefined,
    post_error: ok ? null : (result && (result.error || result.note)) || "The store did not accept the listing.",
    video_url: videoUrl || null,
    check_state: null,
    check_detail: null,
    video_state: null,
    checked_at: null,
  };
  Object.keys(row).forEach((k) => row[k] === undefined && delete row[k]);
  const saved = await rest("marketplace_listings?on_conflict=product_id,account_id", {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates,return=representation" },
    body: JSON.stringify(row),
  });
  return Array.isArray(saved) ? saved[0] : saved;
}

/** Stores one check result on a recorded post. */
async function saveCheckResult({ tenantId, id, state, detail, videoState, attempts, checkedAt }) {
  const t = requireTenantId(tenantId);
  await rest(`marketplace_listings?id=eq.${encodeURIComponent(id)}&tenant_id=eq.${t}`, {
    method: "PATCH",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify({
      check_state: state,
      check_detail: detail || null,
      video_state: videoState || null,
      check_attempts: Number.isFinite(attempts) ? attempts : 0,
      checked_at: checkedAt || new Date().toISOString(),
    }),
  });
}

/** Full product row a repost needs (fields the poster maps from). */
async function getProductForRepost(tenantId, sku) {
  const t = requireTenantId(tenantId);
  const rows = await rest(
    `products?select=sku,title,description,price,quantity,condition,image_url,status,brand,published&sku=eq.${encodeURIComponent(sku)}&tenant_id=eq.${t}&limit=1`
  );
  return rows.length ? rows[0] : null;
}

/** Tenants that have at least one recorded post (for the scheduled check). */
async function listTenantsWithPosts() {
  const [rows, followers] = await Promise.all([
    rest("marketplace_listings?select=tenant_id&status=in.(posted,error)&limit=5000"),
    rest("item_followers?select=tenant_id&state=eq.active&limit=5000"),
  ]);
  return [...new Set([...(rows || []), ...(followers || [])].map((r) => r.tenant_id).filter(Boolean))];
}

/** Create the durable follower only from an owner-confirmed live-post request. */
async function startItemFollower({ tenantId, userId, sku, price, quantity, steps }) {
  const t = requireTenantId(tenantId);
  if (!userId || !(Number(price) > 0) || !Number.isInteger(Number(quantity)) || Number(quantity) < 0) {
    const err = new Error("A confirmed owner, positive price, and valid stock are required to start the Item Follower.");
    err.statusCode = 400;
    throw err;
  }
  const products = await rest(`products?select=id,sku&sku=eq.${encodeURIComponent(sku)}&tenant_id=eq.${t}&limit=1`);
  if (!products.length) {
    const err = new Error("The item was not found for this tenant.");
    err.statusCode = 404;
    throw err;
  }
  const existing = await rest(`item_followers?select=*&tenant_id=eq.${t}&product_id=eq.${encodeURIComponent(products[0].id)}&limit=1`);
  if (existing.length) return existing[0];
  const rows = await rest("item_followers?on_conflict=tenant_id,product_id", {
    method: "POST",
    headers: { Prefer: "resolution=ignore-duplicates,return=representation" },
    body: JSON.stringify({
      tenant_id: tenantId,
      product_id: products[0].id,
      sku,
      approved_by: userId,
      approval_scope: "all_connected",
      state: "active",
      expected_price: Number(price),
      expected_quantity: Number(quantity),
      steps: Array.isArray(steps) ? steps : [],
    }),
  });
  if (Array.isArray(rows) && rows[0]) return rows[0];
  const raced = await rest(`item_followers?select=*&tenant_id=eq.${t}&product_id=eq.${encodeURIComponent(products[0].id)}&limit=1`);
  if (!raced.length) throw new Error("The Item Follower could not be started.");
  return raced[0];
}

async function saveItemCommercialAsset(tenantId, sku, asset) {
  const t = requireTenantId(tenantId);
  const rows = await rest(`products?select=id&sku=eq.${encodeURIComponent(sku)}&tenant_id=eq.${t}&limit=1`);
  if (!rows.length) throw Object.assign(new Error("The inventory item for this commercial no longer exists."), { statusCode: 404 });
  const productId = rows[0].id;
  const existing = await rest(`item_commercial_assets?select=id&tenant_id=eq.${t}&product_id=eq.${encodeURIComponent(productId)}&limit=1`);
  const fields = {
    tenant_id: tenantId, product_id: productId, sku,
    status: asset.status,
    video_url: asset.video_url || null,
    store_url: asset.store_url || null,
    duration_seconds: asset.duration_seconds || null,
    width: asset.width || null,
    height: asset.height || null,
    fps: asset.fps || null,
    source_photo_count: asset.source_photo_count || null,
    music_license: asset.music_license || null,
    music_provenance: asset.music_provenance || {},
    verification: asset.verification || {},
    narration: asset.narration || {},
    error_message: asset.error_message || null,
    generated_at: asset.status === "completed" ? new Date().toISOString() : null,
  };
  if (existing.length) {
    return rest(`item_commercial_assets?id=eq.${encodeURIComponent(existing[0].id)}&tenant_id=eq.${t}`, {
      method: "PATCH", headers: { Prefer: "return=representation" }, body: JSON.stringify(fields),
    });
  }
  return rest("item_commercial_assets", {
    method: "POST", headers: { Prefer: "return=representation" }, body: JSON.stringify(fields),
  });
}

async function getItemCommercialAsset(tenantId, sku) {
  const t = requireTenantId(tenantId);
  const rows = await rest(`item_commercial_assets?select=*&tenant_id=eq.${t}&sku=eq.${encodeURIComponent(sku)}&limit=1`);
  return rows[0] || null;
}

async function getItemFollower(tenantId, followerId) {
  const t = requireTenantId(tenantId);
  const rows = await rest(`item_followers?select=*,products!inner(title,price,quantity,status,image_url,description,condition,slug)&id=eq.${encodeURIComponent(followerId)}&tenant_id=eq.${t}&limit=1`);
  return rows[0] || null;
}

async function getItemFollowerBySku(tenantId, sku) {
  const t = requireTenantId(tenantId);
  const rows = await rest(`item_followers?select=*,products!inner(title,price,quantity,status,image_url,description,condition,slug)&tenant_id=eq.${t}&sku=eq.${encodeURIComponent(sku)}&order=created_at.desc&limit=1`);
  return rows[0] || null;
}

async function listItemFollowers(tenantId, { sku, limit = 200 } = {}) {
  const t = requireTenantId(tenantId);
  const skuFilter = sku ? `&sku=eq.${encodeURIComponent(sku)}` : "";
  return rest(`item_followers?select=*,products!inner(title,price,quantity,status,image_url,description,condition,slug)&tenant_id=eq.${t}${skuFilter}&order=updated_at.desc&limit=${Math.min(500, Math.max(1, Number(limit) || 200))}`);
}

async function saveItemFollower(tenantId, id, fields) {
  const t = requireTenantId(tenantId);
  const allowed = {};
  for (const key of ["state", "stop_reason", "steps", "alert_sent_at", "last_checked_at", "expected_price", "expected_quantity"]) {
    if (Object.prototype.hasOwnProperty.call(fields || {}, key)) allowed[key] = fields[key];
  }
  if (!Object.keys(allowed).length) return getItemFollower(tenantId, id);
  const rows = await rest(`item_followers?id=eq.${encodeURIComponent(id)}&tenant_id=eq.${t}`, {
    method: "PATCH",
    headers: { Prefer: "return=representation" },
    body: JSON.stringify(allowed),
  });
  return Array.isArray(rows) ? rows[0] || null : null;
}

/** Published, in-stock owner inventory with a real live listing URL for the public Shopping feed. */
async function listShoppingFeedProducts(tenantId) {
  const t = requireTenantId(tenantId);
  const products = await rest(`products?select=sku,title,description,price,quantity,image_url,condition,slug,category,created_at&tenant_id=eq.${t}&published=eq.true&status=eq.active&quantity=gt.0&order=updated_at.desc&limit=5000`);
  if (!products.length) return [];
  const links = await rest(`marketplace_listings?select=listing_url,marketplace,status,products!inner(sku)&tenant_id=eq.${t}&status=in.(posted,active)&listing_url=not.is.null&limit=5000`);
  const linkBySku = new Map();
  for (const row of links || []) {
    const sku = row.products?.sku;
    if (sku && row.listing_url && /^https:\/\//i.test(row.listing_url) && !linkBySku.has(sku)) linkBySku.set(sku, row.listing_url);
  }
  return products.filter((product) => linkBySku.has(product.sku) && Number(product.price) > 0).map((product) => ({ ...product, link: linkBySku.get(product.sku) }));
}

async function saveProductDescription(tenantId, sku, description) {
  const t = requireTenantId(tenantId);
  return rest(`products?tenant_id=eq.${t}&sku=eq.${encodeURIComponent(sku)}`, {
    method: "PATCH",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify({ description }),
  });
}

module.exports = {
  publishToInventory,
  listPostRecords,
  recordPostOutcome,
  saveCheckResult,
  getProductForRepost,
  listTenantsWithPosts,
  ensureChannelAccount,
  setProductPublished,
  upsertTenantProduct,
  listInventory,
  listChannelAccounts,
  upsertManualListing,
  syncToFacebook,
  syncToInstagram,
  startItemFollower,
  getItemFollower,
  getItemFollowerBySku,
  listItemFollowers,
  saveItemFollower,
  saveItemCommercialAsset,
  getItemCommercialAsset,
  listShoppingFeedProducts,
  saveProductDescription,
};

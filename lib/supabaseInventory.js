// lib/supabaseInventory.js
// Server-side bridge from Boss Listers MVP to the shared Empire OS
// inventory database (Supabase Postgres `products` table) — the same
// table the eBay sync writes and the website storefront reads.
//
// SERVER-SIDE ONLY: uses SUPABASE_SERVICE_ROLE_KEY, which bypasses RLS.
// Must only ever be imported from pages/api/* (Next.js API routes run on
// the server). Never import from a page/component.

const { ensurePublicUrl, ensurePublicBucketExists, uploadPublicImage } = require("./supabaseStorage");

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
const MAX_IMAGE_BASE64_CHARS = 12_000_000; // ~9MB decoded
const ALLOWED_IMAGE_TYPES = new Set(["image/jpeg", "image/jpg", "image/png", "image/webp", "image/gif"]);

function normalizeCardDetails(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const details = {
    set: raw.set ?? null,
    card_number: raw.cardNumber ?? raw.card_number ?? null,
    grade: raw.grade ?? null,
    grading_company: raw.gradingCompany ?? raw.grading_company ?? null,
    variant: raw.variant ?? raw.parallel ?? null,
  };
  const hasAny = Object.values(details).some((value) => value != null && value !== "");
  return hasAny ? details : null;
}

async function resolveListingImage(listing) {
  const imageUrl = listing.imageUrl || listing.image_url || null;
  const imageBase64 = listing.imageBase64;
  if (imageBase64 && typeof imageBase64 === "string") {
    if (imageBase64.length > MAX_IMAGE_BASE64_CHARS) {
      const err = new Error("Image is too large");
      err.statusCode = 400;
      throw err;
    }
    const mediaType = listing.imageMediaType || "image/jpeg";
    if (!ALLOWED_IMAGE_TYPES.has(mediaType)) {
      const err = new Error("Unsupported image type");
      err.statusCode = 400;
      throw err;
    }
    const buffer = Buffer.from(imageBase64, "base64");
    if (!buffer.length) {
      const err = new Error("Invalid image data");
      err.statusCode = 400;
      throw err;
    }
    const ext = mediaType === "image/png" ? "png" : mediaType === "image/webp" ? "webp" : mediaType === "image/gif" ? "gif" : "jpg";
    const rawName = typeof listing.imageFilename === "string" ? listing.imageFilename : `product-${Date.now()}.${ext}`;
    const filename = rawName.replace(/^.*[\\/]/, "").replace(/[^\w.\-]+/g, "_") || `product-${Date.now()}.${ext}`;
    await ensurePublicBucketExists();
    return uploadPublicImage(buffer, filename, mediaType);
  }
  return ensurePublicUrl(imageUrl);
}

/**
 * Publishes a generated listing into the tenant's inventory as a manual
 * (non-eBay) product. Idempotent on (tenant, SKU). Items later claimed by the
 * eBay sync (source flips to "ebay") become read-only from this app's side.
 */
async function publishToInventory(listing, tenantId, options = {}) {
  requireTenantId(tenantId);
  const { sku, title, description, price, quantity, condition, category } = listing || {};
  if (!sku || !title || typeof price !== "number") {
    const err = new Error("publishToInventory requires sku, title, and numeric price");
    err.statusCode = 400;
    throw err;
  }
  const resolvedImageUrl = await resolveListingImage(listing || {});
  const cardDetails = normalizeCardDetails(listing.cardDetails || listing.card_details);
  const row = {
    sku,
    title,
    description: description || null,
    price,
    quantity: (() => {
      const qty = Number.parseInt(quantity, 10);
      return Number.isInteger(qty) && qty >= 0 ? qty : 1;
    })(),
    image_url: resolvedImageUrl || null,
    condition: condition || null,
    category: category || null,
    card_details: cardDetails,
    status: "active",
    source: "manual",
    published: options.published === false ? false : true,
  };
  try {
    return await upsertTenantProduct(tenantId, row);
  } catch (err) {
    // Migration 0022 may not have been applied yet. Still save the core row.
    if (err.pgCode === "42703" || err.statusCode === 502) {
      const { category: _c, card_details: _d, ...legacyRow } = row;
      return upsertTenantProduct(tenantId, legacyRow);
    }
    throw err;
  }
}

const LIST_COLUMNS =
  "sku,title,description,price,quantity,status,source,image_url,condition,category,card_details,ebay_listing_id,slug,updated_at";
const LIST_COLUMNS_LEGACY =
  "sku,title,description,price,quantity,status,source,image_url,condition,ebay_listing_id,slug,updated_at";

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
  const query = (columns) =>
    rest(`products?select=${columns}&tenant_id=eq.${t}&order=updated_at.desc&limit=200`);
  try {
    return await query(LIST_COLUMNS);
  } catch (err) {
    if (err.pgCode === "42703" || err.statusCode === 502) {
      return query(LIST_COLUMNS_LEGACY);
    }
    throw err;
  }
}

/** One product row with the fields a commercial needs, or null. */
async function getProductForCommercial(tenantId, sku) {
  const t = requireTenantId(tenantId);
  const rows = await rest(
    `products?select=sku,slug,title,description,price,image_url&tenant_id=eq.${t}&sku=eq.${encodeURIComponent(sku)}&limit=1`
  );
  return (rows && rows[0]) || null;
}

const STOCK_COLUMNS_BASE = "sku,title,description,price,cost,quantity,condition,location,image_url,image_urls,category,status,source,ebay_listing_id,last_ebay_quantity,approved_at,published,featured,on_sale,updated_at,created_at,slug";
const STOCK_COLUMNS = `${STOCK_COLUMNS_BASE},listing_config,parent_sku`;
// photo_sources (stock-photo licence provenance) arrives with migration
// 202612280001; stockQuery falls back tier by tier until it is applied.
const STOCK_COLUMNS_FULL = `${STOCK_COLUMNS},photo_sources`;
async function stockQuery(query) {
  try { return await query(STOCK_COLUMNS_FULL); }
  catch (err) {
    if (err.pgCode !== "42703") throw err;
    try { return await query(STOCK_COLUMNS); }
    catch (err2) { if (err2.pgCode === "42703") return query(STOCK_COLUMNS_BASE); throw err2; }
  }
}

/** Every product the tenant has, listed or not, for the in-house stock list. */
async function listStock(tenantId) {
  const t = requireTenantId(tenantId);
  return stockQuery((columns) => rest(`products?select=${columns}&tenant_id=eq.${t}&order=updated_at.desc&limit=2000`));
}

async function getStockItem(tenantId, sku) {
  const t = requireTenantId(tenantId);
  const rows = await stockQuery((columns) => rest(`products?select=${columns}&tenant_id=eq.${t}&sku=eq.${encodeURIComponent(sku)}&limit=1`));
  return (rows && rows[0]) || null;
}

async function insertStockItem(row) {
  requireTenantId(row.tenant_id);
  const rows = await stockQuery((columns) => rest(`products?select=${columns}`, { method: "POST", headers: { Prefer: "return=representation" }, body: JSON.stringify(row) }));
  return rows && rows[0];
}

/** Changes one product, and only if it still is in the state the caller read (updated_at). */
async function updateStockItem(tenantId, sku, changes, expectedUpdatedAt) {
  const t = requireTenantId(tenantId);
  const guard = expectedUpdatedAt ? `&updated_at=eq.${encodeURIComponent(expectedUpdatedAt)}` : "";
  const rows = await stockQuery((columns) => rest(`products?select=${columns}&tenant_id=eq.${t}&sku=eq.${encodeURIComponent(sku)}${guard}`, {
    method: "PATCH",
    headers: { Prefer: "return=representation" },
    body: JSON.stringify({ ...changes, updated_at: new Date().toISOString() }),
  }));
  return (rows && rows[0]) || null;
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
    `marketplace_listings?select=id,marketplace,listing_id,listing_url,posted_at,status,video_url,post_error,check_state,check_detail,video_state,checked_at,updated_at,products!inner(sku,title)&tenant_id=eq.${t}${skuFilter}&order=updated_at.desc&limit=500`
  ).then((rows) =>
    (rows || []).map((row) => ({
      id: row.id,
      marketplace: row.marketplace,
      listing_id: row.listing_id,
      listing_url: row.listing_url,
      posted_at: row.posted_at || null,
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
    `products?select=sku,title,description,price,quantity,condition,image_url&sku=eq.${encodeURIComponent(sku)}&tenant_id=eq.${t}&limit=1`
  );
  return rows.length ? rows[0] : null;
}

/** Tenants that have at least one recorded post (for the scheduled check). */
async function listTenantsWithPosts() {
  const rows = await rest("marketplace_listings?select=tenant_id&status=in.(posted,error)&limit=5000");
  return [...new Set((rows || []).map((r) => r.tenant_id).filter(Boolean))];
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
  getProductForCommercial,
  listStock,
  getStockItem,
  insertStockItem,
  updateStockItem,
  listChannelAccounts,
  upsertManualListing,
  syncToFacebook,
  syncToInstagram,
  normalizeCardDetails,
};

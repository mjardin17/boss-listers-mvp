// Whatnot Seller API connector. Legacy 15-minute sync calls use WHATNOT_API_TOKEN;
// tenant-scoped calls use the seller's encrypted workspace token. A tenant lookup
// never falls back to the shared token. Seller API REST v2; drafts never join a show.
const crypto = require("node:crypto");
const { BaseConnector, CONNECTION_STATUS } = require("./connector");
const { guardToken, classifyError, recordHealth, STATUS } = require("./connectionHealth");
const { guardedCreate, LookupIncompleteError } = require("./createGuard");
const { validateOptionGroup, groupImages } = require("./optionGroup");

const WHATNOT_API_BASE = "https://api.whatnot.com/seller-api/rest/v2";
const API_BASE = WHATNOT_API_BASE;
const TOKEN_MAX_LENGTH = 4096;

class WhatnotListingError extends Error {
  constructor(code, message, { statusCode = 502, step } = {}) {
    super(message);
    this.name = "WhatnotListingError";
    this.code = code;
    this.statusCode = statusCode;
    this.step = step;
  }
}

function apiErrorMessage(json, fallback) {
  if (!json || typeof json !== "object") return fallback;
  const detail = json.detail || json.title || json.message || json.error;
  if (typeof detail === "string" && detail.trim()) return detail.trim();
  return fallback;
}

function toMoney(price, currency) {
  const amount = Number(price);
  if (!Number.isFinite(amount) || amount < 0) return null;
  return { amount: amount.toFixed(2), currency: currency || "USD" };
}

function collectImageUrls(product) {
  if (Array.isArray(product?.media)) {
    return product.media
      .map((m) => (typeof m === "string" ? m : m?.url))
      .filter(Boolean);
  }
  const raw = product?.image_urls || product?.images || product?.imageUrls || [];
  if (typeof raw === "string") return raw ? [raw] : [];
  return Array.isArray(raw) ? raw.filter(Boolean) : [];
}

function buildDimensionProfile(product) {
  if (product?.dimension_profile && typeof product.dimension_profile === "object") {
    return product.dimension_profile;
  }
  const weight = product?.weight;
  const dimensions = product?.dimensions;
  if (!weight && !dimensions) return null;
  const profile = {};
  if (weight && typeof weight === "object") profile.weight = weight;
  else if (weight != null) {
    profile.weight = { value: Number(weight), unit: product.weight_unit || "ounce" };
  }
  if (dimensions && typeof dimensions === "object") profile.dimensions = dimensions;
  return profile.weight || profile.dimensions ? profile : null;
}

function categoryIdOf(product) {
  if (product?.category_id != null) return String(product.category_id);
  if (product?.category && typeof product.category === "object" && product.category.id != null) {
    return String(product.category.id);
  }
  if (typeof product?.category === "string" && /^\d+$/.test(product.category)) {
    return product.category;
  }
  return null;
}


function safeTokenShape(token) {
  return typeof token === "string" && token.length > 0 && token.length <= TOKEN_MAX_LENGTH && !/[\s\u0000-\u001f\u007f]/.test(token);
}

function pagesOf(value) {
  return Array.isArray(value?.data) ? value.data : Array.isArray(value) ? value : [];
}

function normalizeOrderItem(item = {}) {
  const purchase = item.purchased_item || item.product || {};
  const unit = item.unit_price || {};
  const sku = item.sku || purchase.sku || item.variant_external_id || item.product_external_id || null;
  return {
    id: String(item.id || ""),
    orderId: String(item.order_id || ""),
    sku: sku ? String(sku) : null,
    productId: item.product_id ? String(item.product_id) : null,
    variantId: item.variant_id ? String(item.variant_id) : null,
    title: String(purchase.title || item.title || "Whatnot item"),
    description: String(purchase.description || ""),
    quantity: Math.max(1, Math.floor(Number(item.quantity) || 1)),
    unitPrice: Number(unit.amount ?? item.unitPrice ?? 0),
    currency: String(unit.currency || "USD").toUpperCase(),
  };
}

function orderIsSale(order = {}) {
  const status = String(order.status || "").toLowerCase();
  // Seller API statuses: pending, pending_fulfillment, completed, cancelled,
  // failed. pending_fulfillment means payment is complete and can be fulfilled.
  return ["paid", "pending_fulfillment", "completed", "fulfilled", "shipped", "delivered", "succeeded"].includes(status)
    && !order.cancelled_at && !order.cancelledAt;
}

class WhatnotConnector extends BaseConnector {
  constructor({ fetchImpl = fetch, apiBase = process.env.WHATNOT_API_BASE || WHATNOT_API_BASE, sleep } = {}) {
    super("whatnot");
    this.fetchImpl = fetchImpl;
    this.apiBase = String(apiBase).replace(/\/$/, "");
    this.sleep = sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  static ENV = ["WHATNOT_API_TOKEN"];
  static API_BASE = WHATNOT_API_BASE;

  token() {
    return process.env.WHATNOT_API_TOKEN;
  }

  static validatePersonalAccessToken(token) {
    return safeTokenShape(token);
  }

  // Whatnot 429 retry: only reads (GET) and idempotent /inventory/set are retried.
  // POST /products is never auto-retried. Retry-After is honoured when present;
  // otherwise a short growing capped delay is used. Total retries stay small so
  // a full sync pass remains well inside 15 minutes.
  static MAX_429_RETRIES = 3;
  static RETRY_DELAYS_MS = Object.freeze([500, 1500]);

  async request(method, path, { body, timeout = 30_000, ok, step, tenantId } = {}) {
    if (tenantId) throw new WhatnotListingError("tenant_auth_required", "Use tenant-scoped Whatnot methods for a workspace connection.", { statusCode: 409, step });
    const token = this.token();

    // Retry only reads and idempotent /inventory/set (same idempotency_key is re-sent).
    // Never auto-retry POST /products or any other write.
    const isRead = method === "GET";
    const isIdempotentInventory = method === "POST" && path === "/inventory/set";
    const retryable = isRead || isIdempotentInventory;

    let res = null;
    let json = null;

    for (let attempt = 1; attempt <= WhatnotConnector.MAX_429_RETRIES; attempt += 1) {
      try {
        res = await this.fetchImpl(`${this.apiBase}${path}`, {
          method,
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: "application/json",
            ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
          },
          body: body !== undefined ? JSON.stringify(body) : undefined,
          signal: AbortSignal.timeout(timeout),
        });
      } catch (err) {
        if (ok) {
          throw new WhatnotListingError(
            "request_failed",
            err.name === "TimeoutError" ? `Whatnot did not respond within ${Math.round(timeout / 1000)}s` : `Whatnot request failed: ${err.message}`,
            { statusCode: 502, step },
          );
        }
        throw err;
      }

      json = await res.json().catch(() => null);

      // 429: retry only if eligible and attempts remain.
      if (res.status === 429 && retryable && attempt < WhatnotConnector.MAX_429_RETRIES) {
        const retryAfter = res.headers?.get("Retry-After");
        let delayMs;
        if (retryAfter) {
          delayMs = Number(retryAfter) * 1000;
          if (!Number.isFinite(delayMs) || delayMs < 0) delayMs = WhatnotConnector.RETRY_DELAYS_MS[0];
        } else {
          delayMs = WhatnotConnector.RETRY_DELAYS_MS[Math.min(attempt - 1, WhatnotConnector.RETRY_DELAYS_MS.length - 1)] || 500;
        }
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        continue;
      }

      break;
    }

    if (ok && !ok.includes(res.status)) {
      throw new WhatnotListingError(
        "listing_failed",
        `Whatnot ${step || path} failed (HTTP ${res.status}): ${apiErrorMessage(json, "unexpected response")}`,
        { statusCode: res.status, step },
      );
    }
    return { res, json };
  }


  async _request(method, route, { tenantId, token, body, query, signal } = {}) {
    const accessToken = token || await this._getAccessToken(tenantId);
    if (!accessToken) throw new WhatnotListingError("whatnot_not_connected", "Whatnot is not connected for this workspace.", { statusCode: 409 });
    const url = new URL(`${this.apiBase}${route.startsWith("/") ? route : `/${route}`}`);
    for (const [key, value] of Object.entries(query || {})) {
      if (value !== undefined && value !== null && value !== "") url.searchParams.set(key, String(value));
    }
    let response;
    try {
      response = await this.fetchImpl(url, {
        method,
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: "application/json",
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: signal || AbortSignal.timeout(12_000),
      });
    } catch (error) {
      throw new WhatnotListingError("whatnot_transport", "Whatnot could not be reached. No credentials were included in the error.", { statusCode: 502, step: "request" });
    }
    const responseBody = response.status === 204 ? null : await response.json().catch(() => null);
    if (!response.ok) {
      const statusCode = response.status;
      const code = statusCode === 401 ? "whatnot_token_refused" : statusCode === 403 ? "whatnot_permission_denied" : "whatnot_api_error";
      const message = statusCode === 401
        ? "Whatnot rejected the saved personal access token. Reconnect Whatnot."
        : statusCode === 403
          ? "Whatnot denied this request. Check Seller API permissions and account access; reconnect if needed. No credential was included in the error."
          : `Whatnot request failed (HTTP ${statusCode}).`;
      if ((statusCode === 401 || statusCode === 403) && tenantId) {
        await recordHealth({ platform: "whatnot", tenantId, status: STATUS.NEEDS_RECONNECT, code, now: Date.now() });
      }
      throw new WhatnotListingError(code, message, { statusCode, step: "request" });
    }
    return responseBody;
  }

  async authenticateToken(token) {
    if (!safeTokenShape(token)) throw new WhatnotListingError("invalid_token", "Enter a valid Whatnot personal access token.", { statusCode: 400 });
    const seller = await this._request("GET", "/users/me", { token });
    if (!seller || !seller.id) throw new WhatnotListingError("invalid_seller_response", "Whatnot did not return a seller identity.", { statusCode: 502 });
    return { id: String(seller.id), username: seller.username ? String(seller.username).slice(0, 100) : null, displayName: seller.display_name ? String(seller.display_name).slice(0, 100) : null };
  }

  async _getAccessToken(tenantId) {
    return guardToken({ platform: "whatnot", tenantId, load: () => this._loadTenantToken(tenantId) });
  }

  async _loadTenantToken(tenantId) {
    if (!tenantId) throw new WhatnotListingError("whatnot_not_connected", "Whatnot is not connected for this workspace.", { statusCode: 409 });
    const env = process.env;
    if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
      throw new WhatnotListingError("service_role_key_missing", "Whatnot connection storage is not configured on this server.", { statusCode: 503 });
    }
    let response;
    try {
      response = await this.fetchImpl(`${env.SUPABASE_URL}/rest/v1/rpc/get_decrypted_marketplace_token`, {
        method: "POST",
        headers: {
          apikey: env.SUPABASE_SERVICE_ROLE_KEY,
          Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ p_tenant_id: tenantId, p_marketplace: "whatnot", p_environment: "production" }),
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      throw new WhatnotListingError("whatnot_token_lookup_failed", "Could not read the saved Whatnot connection.", { statusCode: 502 });
    }
    if (!response.ok) throw new WhatnotListingError("whatnot_token_lookup_failed", `Could not read the saved Whatnot connection (HTTP ${response.status}).`, { statusCode: 502 });
    const token = await response.json().catch(() => null);
    if (!safeTokenShape(token)) throw new WhatnotListingError("whatnot_not_connected", "Whatnot is not connected for this workspace.", { statusCode: 409 });
    return token;
  }

  async testTenantConnection(tenantId) {
    try {
      const seller = await this.authenticateToken(await this._getAccessToken(tenantId));
      const name = seller.username ? ` as @${seller.username}` : "";
      return { status: CONNECTION_STATUS.CONNECTED, detail: `Whatnot is connected${name}.` };
    } catch (error) {
      const healthStatus = error.code === "whatnot_not_connected" ? STATUS.NOT_CONNECTED : classifyError(error);
      await recordHealth({ platform: "whatnot", tenantId, status: healthStatus, code: error.code || "probe_failed", now: Date.now() });
      return { status: CONNECTION_STATUS.CONFIG_REQUIRED, detail: error.message };
    }
  }

  async getConnectionStatus() {
    if (!this.hasRequiredEnv(WhatnotConnector.ENV)) {
      return {
        status: CONNECTION_STATUS.NOT_CONNECTED,
        detail: "Optional — not configured. In Seller Hub → Seller API, generate a personal access token (it starts with wn_pat_tk_) and set WHATNOT_API_TOKEN. Docs: https://developers.whatnot.com/getting-started/authentication",
      };
    }
    return {
      status: CONNECTION_STATUS.CONFIG_REQUIRED,
      detail: "Credentials present — run Test Connection to verify (never assumed connected without a live test).",
    };
  }

  async testConnection() {
    if (!this.hasRequiredEnv(WhatnotConnector.ENV)) {
      return { status: CONNECTION_STATUS.NOT_CONNECTED, detail: "WHATNOT_API_TOKEN is not set." };
    }
    try {
      const { res, json } = await this.request("GET", "/users/me", { timeout: 10_000 });
      if (res.ok && json?.username) {
        const name = json.display_name ? ` (${json.display_name})` : "";
        const live = json.can_go_live === true ? ", approved to go live" : "";
        return { status: CONNECTION_STATUS.CONNECTED, detail: `Connected as @${json.username}${name}${live}.` };
      }
      if (res.status === 401 || res.status === 403) {
        return { status: CONNECTION_STATUS.CONFIG_REQUIRED, detail: `Whatnot rejected the token (HTTP ${res.status}): ${apiErrorMessage(json, "unauthenticated")}` };
      }
      return { status: CONNECTION_STATUS.CONFIG_REQUIRED, detail: `Whatnot /users/me failed (HTTP ${res.status}): ${apiErrorMessage(json, "unexpected response")}` };
    } catch (err) {
      return { status: CONNECTION_STATUS.CONFIG_REQUIRED, detail: err.name === "TimeoutError" ? "Whatnot did not respond within 10s" : `Whatnot request failed: ${err.message}` };
    }
  }

  async authenticate() {
    const result = await this.testConnection();
    return { connected: result.status === CONNECTION_STATUS.CONNECTED, detail: result.detail };
  }

  async getTenantMetadata(tenantId) {
    const env = process.env;
    if (!tenantId || !env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) return {};
    const response = await this.fetchImpl(`${env.SUPABASE_URL}/rest/v1/rpc/get_marketplace_connection_metadata`, {
      method: "POST",
      headers: { apikey: env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ p_tenant_id: tenantId, p_marketplace: "whatnot", p_environment: "production" }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new WhatnotListingError("whatnot_metadata_lookup_failed", `Could not read Whatnot settings (HTTP ${response.status}).`, { statusCode: 502 });
    const metadata = await response.json().catch(() => null);
    return metadata && typeof metadata === "object" ? metadata : {};
  }

  async listProducts({ tenantId, limit = 50, maxPages = 200 } = {}) {
    const products = [];
    let cursor = null;
    for (let page = 0; page < maxPages; page += 1) {
      const result = await this._request("GET", "/products", { tenantId, query: { limit: Math.min(50, Math.max(1, limit)), cursor, reverse: true } });
      products.push(...pagesOf(result));
      cursor = result?.next_cursor || null;
      if (!cursor) return products;
      await this.sleep(110);
    }
    throw new LookupIncompleteError("Whatnot inventory is too large to finish a safe duplicate check. Nothing was created.", { platform: "Whatnot" });
  }

  async listVariants(productId, { tenantId, maxPages = 20 } = {}) {
    const variants = [];
    let cursor = null;
    for (let page = 0; page < maxPages; page += 1) {
      const result = await this._request("GET", `/products/${encodeURIComponent(productId)}/variants`, { tenantId, query: { limit: 50, cursor } });
      variants.push(...pagesOf(result));
      cursor = result?.next_cursor || null;
      if (!cursor) return variants;
      await this.sleep(110);
    }
    throw new LookupIncompleteError("Whatnot variants could not be fully checked. Nothing was created.", { platform: "Whatnot" });
  }

  async _saveProductLink(tenantId, sku, productId, variantId) {
    if (!tenantId) throw new WhatnotListingError("whatnot_not_connected", "Connect Whatnot before linking inventory.", { statusCode: 409 });
    const env = process.env;
    if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) throw new WhatnotListingError("link_storage_unavailable", "Whatnot draft was created but its inventory link could not be stored; check server configuration before retrying.", { statusCode: 503 });
    const response = await this.fetchImpl(`${env.SUPABASE_URL}/rest/v1/whatnot_product_links?on_conflict=tenant_id,sku`, {
      method: "POST",
      headers: { apikey: env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`, "Content-Type": "application/json", Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify({ tenant_id: tenantId, sku: String(sku), whatnot_product_id: String(productId), whatnot_variant_id: String(variantId), updated_at: new Date().toISOString() }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new WhatnotListingError("link_storage_failed", `Whatnot draft was created, but its inventory link could not be stored (HTTP ${response.status}). Review the Whatnot product before retrying.`, { statusCode: 502 });
  }

  async _linkExistingProduct(existing, sku, { tenantId } = {}) {
    const variants = await this.listVariants(existing.id, { tenantId });
    const variant = variants.find((entry) => String(entry.sku || "") === sku || String(entry.external_id || "") === sku);
    if (!variant?.id) throw new WhatnotListingError("existing_variant_unmatched", "An existing Whatnot product uses this SKU, but its variant could not be safely identified. Nothing new was created or changed.", { statusCode: 409, step: "lookup" });
    await this._saveProductLink(tenantId, sku, existing.id, variant.id);
    return {
      ok: true,
      dry_run: false,
      draft: null,
      published: false,
      reused: true,
      requiresReview: true,
      sku,
      productId: String(existing.id),
      id: String(existing.id),
      variantId: String(variant.id),
      url: existing.url || null,
      note: "A matching Whatnot product already exists. No remote fields were changed; review its status in Whatnot.",
    };
  }

  async _findExistingDraft(product, { tenantId } = {}) {
    const sku = String(product?.sku || product?.external_id || "").trim();
    const products = await this.listProducts({ tenantId });
    for (const existing of products) {
      if (sku && String(existing.external_id || "") === sku) {
        return { live: true, result: await this._linkExistingProduct(existing, sku, { tenantId }) };
      }
    }
    return null;
  }

  static WHATNOT_GROUP_MAX = 2048;

  static buildCreateBody(group, items, { categoryId, dimension_profile, dimensionProfile } = {}) {
    const lot = group.mode === "lot";
    return {
      category: { id: categoryId },
      dimension_profile: dimension_profile || dimensionProfile || group.dimension_profile || null,
      title: group.title,
      description: group.description || "",
      external_id: String(group.parent_sku || items[0].sku).slice(0, 150),
      media: groupImages(items, 10).map((url) => ({ url, alt: "front" })),
      ...(lot ? {} : { options: [{ name: "Option", values: items.map((item) => item.title) }] }),
    };
  }

  // Build a one-product/one-option-axis Whatnot preview or, only after the
  // explicit live confirmation, create variants and set their own prices/stock.
  async createGroupListing(group, { dryRun = true, confirm, tenantId } = {}) {
    const check = validateOptionGroup(group, { site: "Whatnot", maxOptions: WhatnotConnector.WHATNOT_GROUP_MAX });
    if (!check.ok) throw new WhatnotListingError("invalid_group", check.errors.join("; "), { statusCode: 400 });
    const { categoryFor } = require("../whatnotSync");
    const categoryId = group.category_id || categoryFor(group.title);
    const items = check.items;
    const lot = check.mode === "lot";
    const parentSku = String(group.parent_sku || items[0].sku);
    const dimensionProfile = group.dimension_profile || (group.weight && group.dimensions ? { weight: group.weight, dimensions: group.dimensions } : null);
    const payload = {
      createProduct: { method: "POST", path: "/products", body: WhatnotConnector.buildCreateBody({ ...group, mode: check.mode }, items, { categoryId: categoryId || "<picked from title>", dimensionProfile: dimensionProfile || { dimensions: "<required>", weight: "<required>" } }) },
      priceVariants: lot ? [{ id: "<the single variant>", price: Number(group.lot_price), sku: parentSku, external_id: parentSku }] : items.map((item) => ({ id: `<variant for ${item.title}>`, price: Number(item.price), sku: item.sku, external_id: item.sku })),
      setInventory: lot ? [{ variant_id: "<the single variant>", quantity: Math.min(...items.map((item) => item.quantity)) }] : items.map((item) => ({ variant_id: `<variant for ${item.title}>`, quantity: item.quantity })),
      merchandising: { method: "POST", path: "/merchandising/products/{product_id}", body: { transaction_type: "buy_it_now" } },
    };
    if (!categoryId) return { ok: false, dry_run: true, published: false, error: `Whatnot has no honest category for "${group.title}".`, payload, note: "Preview only — nothing was posted." };
    if (dryRun) return { ok: true, dry_run: true, published: false, payload, would_call: ["POST Whatnot /products", "GET Whatnot /products/{id}/variants", "PATCH Whatnot /products/{id}/variants", "POST Whatnot /inventory/set", "POST Whatnot /merchandising/products/{id}"], note: "Preview only — nothing was posted." };
    if (confirm !== "PUBLISH_LIVE") return { ok: false, dry_run: false, published: false, error: "Live group publishing requires owner confirmation." };
    if (!tenantId) throw new WhatnotListingError("whatnot_not_connected", "Connect Whatnot before publishing a group.", { statusCode: 409 });
    if (!dimensionProfile) throw new WhatnotListingError("whatnot_no_dimensions", "Whatnot needs the group's real package weight and dimensions before creating a live listing.", { statusCode: 400, step: "create" });
    if (!group.image_url && !items.some((item) => /^https:\/\//i.test(item.image_url || ""))) throw new WhatnotListingError("image_required", "A public HTTPS photo is required before creating a Whatnot group.", { statusCode: 400 });

    const created = await this._request("POST", "/products", { tenantId, body: WhatnotConnector.buildCreateBody({ ...group, mode: check.mode }, items, { categoryId, dimensionProfile }) });
    const productId = String(created?.id || "");
    if (!productId) throw new WhatnotListingError("whatnot_no_product_id", "Whatnot created no product ID.", { statusCode: 502, step: "create" });
    const variants = await this.listVariants(productId, { tenantId });
    if (!variants.length) throw new WhatnotListingError("whatnot_no_variants", "Whatnot created the product but returned no variants.", { statusCode: 502, step: "variants" });
    const pick = (item) => lot ? variants[0] : (() => {
      const wanted = item.title.toLowerCase();
      const hits = variants.filter((variant) => JSON.stringify([variant.options, variant.option_values, variant.selected_options, variant.values, variant.sku]).toLowerCase().includes(wanted));
      if (hits.length !== 1) throw new WhatnotListingError("whatnot_variant_match", `Whatnot could not uniquely match the option "${item.title}".`, { statusCode: 502, step: "variants" });
      return hits[0];
    })();
    const priced = items.map((item) => { const variant = pick(item); return { id: String(variant.id), price: lot ? Number(group.lot_price) : Number(item.price), sku: lot ? parentSku : item.sku, external_id: lot ? parentSku : item.sku }; });
    for (let start = 0; start < priced.length; start += 10) {
      await this._request("PATCH", `/products/${encodeURIComponent(productId)}/variants`, { tenantId, body: { variants: priced.slice(start, start + 10) } });
    }
    const stock = items.map((item) => ({ variantId: String(pick(item).id), quantity: lot ? Math.min(...items.map((entry) => entry.quantity)) : item.quantity, key: `${tenantId}:${parentSku}:${productId}:${item.sku}` }));
    const inventory = await this.setInventory(stock, { tenantId });
    if (inventory.results.length !== stock.length || inventory.results.some((entry) => !["applied", "unchanged", "already_applied"].includes(entry.status))) throw new WhatnotListingError("whatnot_inventory_refused", "Whatnot did not confirm inventory for every option. Review the product before retrying.", { statusCode: 502, step: "inventory" });
    await this._request("POST", `/merchandising/products/${encodeURIComponent(productId)}`, { tenantId, body: { transaction_type: "buy_it_now" } });
    return { ok: true, dry_run: false, published: true, listingId: productId, url: created.url || `https://whatnot.com/product/${productId}`, products: items.length, steps: [`category ${categoryId}`, `${items.length} option(s) priced`, `${stock.length} option(s) stocked`, "on sale (buy it now)"] };
  }

  async createListing(product, options = {}) {
    if (options?.tenantId) return this.createTenantListing(product, options);
    return this.createEnvironmentListing(product, options);
  }

  async createTenantListing(product, options = {}) {
    const { dryRun = true, confirm, tenantId } = options;
    if (!product?.sku || !product?.title) throw new WhatnotListingError("missing_fields", "product.sku and product.title are required.", { statusCode: 400 });
    if (dryRun) return { ok: true, dry_run: true, draft: true, published: false, sku: product.sku, would_create: { title: product.title, external_id: product.sku }, note: "Dry run only. Nothing was created." };
    if (confirm !== "CREATE_WHATNOT_DRAFT") throw new WhatnotListingError("approval_required", "Explicit owner confirmation is required before creating a Whatnot draft.", { statusCode: 403 });
    if (!tenantId) throw new WhatnotListingError("whatnot_not_connected", "Connect Whatnot before creating a Whatnot draft.", { statusCode: 409 });

    const image = product.imageUrl || product.image_url || product.image_urls?.[0] || product.images?.[0]?.url || product.images?.[0];
    const currency = String(product.currency || "USD").toUpperCase();
    const price = Number(product.price);
    if (!Number.isFinite(price) || price <= 0) throw new WhatnotListingError("invalid_price", "A positive listing price is required to create a Whatnot draft.", { statusCode: 400 });
    if (!image || !/^https:\/\//i.test(String(image))) throw new WhatnotListingError("image_required", "Whatnot requires one public HTTPS item photo for a sale-ready draft.", { statusCode: 400 });
    const create = async () => {
      const metadata = await this.getTenantMetadata(tenantId);
      const categoryId = product.whatnotCategoryId || product.whatnot_category_id || product.category_id || metadata.whatnot_category_id;
      const dimensionProfileId = product.whatnotDimensionProfileId || product.whatnot_dimension_profile_id || metadata.whatnot_dimension_profile_id;
      if (!categoryId || !dimensionProfileId) throw new WhatnotListingError("draft_configuration_missing", "Set a Whatnot category ID and shipping dimension profile in Connected Accounts before creating a draft.", { statusCode: 400 });
      const profiles = await this.getDimensionProfiles({ tenantId, limit: 50 });
      const profile = profiles.find((entry) => String(entry.id) === String(dimensionProfileId) && entry.active !== false);
      if (!profile?.dimensions || !profile?.weight) throw new WhatnotListingError("dimension_profile_unavailable", "The saved Whatnot shipping profile is unavailable or incomplete. Choose an active profile in Connected Accounts.", { statusCode: 409 });
      const productBody = {
        title: String(product.title).slice(0, 850),
        description: String(product.description || "").slice(0, 5000),
        category: { id: String(categoryId) },
        dimension_profile: { dimensions: profile.dimensions, weight: profile.weight },
        external_id: String(product.sku).slice(0, 150),
        media: [{ url: String(image), alt: String(product.title).slice(0, 200) }],
      };
      const created = await this._request("POST", "/products", { tenantId, body: productBody });
      if (!created?.id) throw new WhatnotListingError("product_create_failed", "Whatnot created no product ID; the draft was not marked successful.", { statusCode: 502, step: "create" });
      const variants = await this.listVariants(created.id, { tenantId });
      const variant = variants[0];
      if (!variant?.id) throw new WhatnotListingError("variant_missing", "Whatnot created the inventory product but returned no variant. Review it in Whatnot before retrying.", { statusCode: 502, step: "variants" });
      const variantUpdate = await this._request("PATCH", `/products/${encodeURIComponent(created.id)}/variants`, {
        tenantId,
        body: { allow_partial_updates: false, variants: [{ id: String(variant.id), sku: String(product.sku).slice(0, 255), price: { amount: price.toFixed(2), currency }, media: [{ url: String(image), alt: String(product.title).slice(0, 200) }] }] },
      });
      if (Array.isArray(variantUpdate?.errors) && variantUpdate.errors.length) throw new WhatnotListingError("variant_update_failed", "Whatnot did not accept all draft variant fields. Review the draft in Whatnot before retrying.", { statusCode: 502, step: "variants" });
      const quantity = Math.max(0, Math.floor(Number(product.quantity) || 0));
      const inventoryUpdate = await this.setInventory([{ variantId: String(variant.id), quantity, key: `${tenantId}:${product.sku}:${created.id}:${quantity}:${product.updated_at || "draft"}` }], { tenantId });
      if (inventoryUpdate.results.length !== 1 || inventoryUpdate.results.some((entry) => !["applied", "unchanged"].includes(entry.status))) throw new WhatnotListingError("inventory_update_failed", "Whatnot did not confirm the draft inventory quantity. Review the product in Whatnot before retrying.", { statusCode: 502, step: "inventory" });
      await this._saveProductLink(tenantId, product.sku, created.id, variant.id);
      return { ok: true, dry_run: false, draft: true, published: false, sku: String(product.sku), id: String(created.id), productId: String(created.id), variantId: String(variant.id), url: created.url || null };
    };
    const outcome = await guardedCreate({
      findExisting: () => this._findExistingDraft(product, { tenantId }),
      create,
      sleep: options.sleep,
    });
    return { ...outcome.value, reused: outcome.reused, attempts: outcome.attempts, lookup: outcome.lookup };
  }

  async syncInventory(items = [], { tenantId } = {}) {
    if (tenantId) throw new WhatnotListingError("tenant_auth_required", "Use setInventory() for a workspace connection.", { statusCode: 409 });
    if (!this.hasRequiredEnv(WhatnotConnector.ENV)) {
      throw new WhatnotListingError("whatnot_not_configured", "WHATNOT_API_TOKEN must be set.", { statusCode: 409 });
    }
    if (!Array.isArray(items) || !items.length) {
      throw new WhatnotListingError("missing_fields", "items[] with variant_id and quantity is required", { statusCode: 400 });
    }
    const payload = items.map((item) => ({
      variant_id: item.variant_id,
      quantity: Number(item.quantity),
      idempotency_key: item.idempotency_key || crypto.randomUUID(),
    }));
    const results = [];
    for (let i = 0; i < payload.length; i += 10) {
      const inv = await this.request("POST", "/inventory/set", {
        body: { items: payload.slice(i, i + 10) },
        ok: [200, 207],
        step: "set_inventory",
      });
      if (Array.isArray(inv.json?.results)) results.push(...inv.json.results);
    }
    return { ok: true, results };
  }



  async createEnvironmentListing(product, options = {}) {
    const { dryRun = true, confirm } = options;
    if (!product?.title) {
      throw new WhatnotListingError("missing_fields", "product.title is required", { statusCode: 400 });
    }

    const categoryId = categoryIdOf(product);
    const dimensionProfile = buildDimensionProfile(product);
    const currency = product.currency || "USD";
    const money = toMoney(product.price, currency);
    const quantity = product.quantity == null ? 1 : Number(product.quantity);
    const imageUrls = collectImageUrls(product);
    const transactionType = product.transaction_type === "auction" ? "auction" : "buy_it_now";
    const reserveForLive = product.reserve_for_live === true;
    const createBody = {
      title: product.title,
      description: product.description || undefined,
      category: categoryId ? { id: categoryId } : undefined,
      dimension_profile: dimensionProfile || undefined,
      external_id: product.sku || product.external_id || undefined,
      media: imageUrls.length ? imageUrls.map((url, i) => ({ url, alt: i === 0 ? "main" : `image-${i + 1}` })) : undefined,
      attributes: Array.isArray(product.attributes) ? product.attributes : undefined,
      options: Array.isArray(product.options) ? product.options : undefined,
    };

    const planned = {
      create: { method: "POST", path: "/products", body: createBody },
      price: money,
      quantity,
      transaction_type: transactionType,
      reserve_for_live: reserveForLive,
      show_ids: product.show_ids || undefined,
    };

    if (dryRun) {
      return {
        ok: true,
        dry_run: true,
        published: false,
        payload: planned,
        would_call: [
          `POST ${API_BASE}/products`,
          `GET ${API_BASE}/products/{id}/variants`,
          `PATCH ${API_BASE}/products/{id}/variants`,
          `POST ${API_BASE}/inventory/set`,
          `POST ${API_BASE}/merchandising/products/{id}`,
          'Live publish only with confirm: "PUBLISH_LIVE"',
        ],
      };
    }

    if (!this.hasRequiredEnv(WhatnotConnector.ENV)) {
      throw new WhatnotListingError("whatnot_not_configured", "WHATNOT_API_TOKEN must be set.", { statusCode: 409 });
    }
    if (confirm !== "PUBLISH_LIVE") {
      return { ok: true, dry_run: false, published: false, note: 'Live call skipped — pass confirm: "PUBLISH_LIVE" to actually create the listing.', payload: planned };
    }
    if (!categoryId) {
      throw new WhatnotListingError("missing_fields", "product.category_id is required to publish a Whatnot listing (see https://developers.whatnot.com/taxonomy).", { statusCode: 400, step: "validate" });
    }
    if (!dimensionProfile) {
      throw new WhatnotListingError("missing_fields", "product.dimension_profile (or weight/dimensions) is required to publish a Whatnot listing.", { statusCode: 400, step: "validate" });
    }
    if (!money) {
      throw new WhatnotListingError("missing_fields", "product.price is required to publish a Whatnot listing.", { statusCode: 400, step: "validate" });
    }
    if (!Number.isFinite(quantity) || quantity < 0) {
      throw new WhatnotListingError("missing_fields", "product.quantity must be a non-negative number.", { statusCode: 400, step: "validate" });
    }

    const created = await this.request("POST", "/products", { body: createBody, ok: [201], step: "create_product" });
    const productId = created.json?.id;
    if (!productId) {
      throw new WhatnotListingError("listing_failed", "Whatnot created a product but returned no id.", { statusCode: 502, step: "create_product" });
    }

    const variantsPage = await this.request("GET", `/products/${productId}/variants?limit=50`, { ok: [200], step: "list_variants" });
    const variants = Array.isArray(variantsPage.json?.data) ? variantsPage.json.data : [];
    if (!variants.length) {
      throw new WhatnotListingError("listing_failed", "Whatnot created the product but returned no variants to price.", { statusCode: 502, step: "list_variants" });
    }

    const variantPatches = variants.map((v, i) => {
      const patch = { id: v.id, price: money };
      if (product.sku && i === 0) patch.sku = product.sku;
      if (imageUrls[0] && i === 0) patch.media = [{ url: imageUrls[0], alt: "main" }];
      return patch;
    });
    for (let i = 0; i < variantPatches.length; i += 10) {
      await this.request("PATCH", `/products/${productId}/variants`, {
        body: { variants: variantPatches.slice(i, i + 10) },
        ok: [200, 207],
        step: "price_variants",
      });
    }

    const inventoryItems = variants.map((v) => ({
      variant_id: v.id,
      quantity,
      idempotency_key: crypto.randomUUID(),
    }));
    for (let i = 0; i < inventoryItems.length; i += 10) {
      const inv = await this.request("POST", "/inventory/set", {
        body: { items: inventoryItems.slice(i, i + 10) },
        ok: [200, 207],
        step: "set_inventory",
      });
      const results = inv.json?.results;
      if (Array.isArray(results) && results.some((r) => r && r.error && r.error !== "already_applied")) {
        throw new WhatnotListingError("inventory_failed", "Whatnot rejected one or more inventory updates.", { statusCode: 502, step: "set_inventory" });
      }
    }

    const merchBody = { transaction_type: transactionType };
    if (product.reserve_for_live != null) merchBody.reserve_for_live = reserveForLive;
    if (Array.isArray(product.show_ids) && product.show_ids.length) {
      merchBody.shows = { show_ids: product.show_ids, strategy: "ADD" };
    }
    const merch = await this.request("POST", `/merchandising/products/${productId}`, {
      body: merchBody,
      ok: [200],
      step: "merchandise",
    });

    return {
      ok: true,
      dry_run: false,
      published: true,
      listingId: productId,
      url: created.json?.url || null,
      transaction_type: merch.json?.transaction_type || transactionType,
      reserved_for_live: merch.json?.reserved_for_live,
    };
  }

  async setInventory(items, { tenantId } = {}) {
    if (!Array.isArray(items) || items.length === 0) return { results: [] };
    const results = [];
    for (let start = 0; start < items.length; start += 10) {
      const batch = items.slice(start, start + 10).map((item) => {
        const quantity = Math.floor(Number(item.quantity));
        if (!item.variantId || !Number.isFinite(quantity) || quantity < 0) throw new WhatnotListingError("invalid_inventory", "Each Whatnot stock update needs a variant ID and a non-negative quantity.", { statusCode: 400 });
        const key = String(item.key || crypto.createHash("sha256").update(`${tenantId}:${item.variantId}:${quantity}`).digest("hex")).slice(0, 255);
        return { variant_id: String(item.variantId), quantity, idempotency_key: key };
      });
      const result = await this._request("POST", "/inventory/set", { tenantId, body: { items: batch } });
      results.push(...(Array.isArray(result?.results) ? result.results : []));
    }
    return { results };
  }

  async importOrders({ tenantId, maxPages = 50, pageSize = 50, since = null } = {}) {
    const orders = [];
    const sinceMs = since ? Date.parse(since) : null;
    let cursor = null;
    for (let page = 0; page < maxPages; page += 1) {
      const result = await this._request("GET", "/orders", { tenantId, query: { limit: Math.min(50, Math.max(1, pageSize)), cursor, reverse: true } });
      const pageOrders = pagesOf(result);
      let crossedWatermark = false;
      for (const order of pageOrders) {
        const createdAt = order.created_at || null;
        const createdMs = Date.parse(createdAt || "");
        if (sinceMs != null && Number.isFinite(createdMs) && createdMs < sinceMs) { crossedWatermark = true; continue; }
        const items = await this._listOrderItems(String(order.id), { tenantId });
        orders.push({
          id: String(order.id),
          status: String(order.status || "unknown").toLowerCase(),
          showId: order.show_id ? String(order.show_id) : null,
          createdAt,
          updatedAt: order.updated_at || null,
          cancelledAt: order.cancelled_at || null,
          total: Number(order.amounts?.total?.amount ?? 0),
          currency: String(order.amounts?.total?.currency || "USD").toUpperCase(),
          items,
        });
      }
      cursor = result?.next_cursor || null;
      if (!cursor || crossedWatermark) return orders;
      await this.sleep(110);
    }
    if (cursor) throw new WhatnotListingError("orders_page_limit", "Whatnot orders exceeded the safe paging limit. The stock-sync watermark was not advanced.", { statusCode: 502 });
    return orders;
  }

  async _listOrderItems(orderId, { tenantId } = {}) {
    const items = [];
    let cursor = null;
    for (let page = 0; page < 20; page += 1) {
      const result = await this._request("GET", `/orders/${encodeURIComponent(orderId)}/items`, { tenantId, query: { limit: 50, cursor } });
      items.push(...pagesOf(result).map(normalizeOrderItem));
      cursor = result?.next_cursor || null;
      if (!cursor) return items;
      await this.sleep(110);
    }
    throw new WhatnotListingError("orders_page_limit", "Whatnot order items exceeded the safe paging limit.", { statusCode: 502 });
  }

  async listShows({ tenantId, status = "scheduled", limit = 50 } = {}) {
    const result = await this._request("GET", "/shows", { tenantId, query: { status, limit: Math.min(50, Math.max(1, limit)) } });
    return pagesOf(result);
  }

  async getShow(showId, { tenantId } = {}) {
    return this._request("GET", `/shows/${encodeURIComponent(showId)}`, { tenantId });
  }

  async getDimensionProfiles({ tenantId, limit = 50 } = {}) {
    const result = await this._request("GET", "/shipping/dimension_profiles", { tenantId, query: { limit: Math.min(50, Math.max(1, limit)) } });
    return pagesOf(result);
  }

  async setProductShowMerchandising() {
    throw new WhatnotListingError("draft_only", "Whatnot draft creation does not add products to a live show.", { statusCode: 403 });
  }

  async updateListing() { this.unsupported("updateListing"); }
  async endListing() { this.unsupported("endListing"); }
}

module.exports = { WhatnotConnector, WhatnotListingError, WHATNOT_API_BASE, normalizeOrderItem, orderIsSale, pagesOf, safeTokenShape };

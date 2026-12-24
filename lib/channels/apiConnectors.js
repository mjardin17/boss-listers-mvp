// lib/channels/apiConnectors.js
// Official-API connector structures: eBay, Etsy, Shopify, WooCommerce.
// Each is a real skeleton against the provider's documented API with
// working env-var detection and honest status reporting — but every
// network-touching method guards on credentials and NONE claims
// "connected" without a live authenticated test call succeeding.

const fs = require("fs");
const path = require("path");
const { BaseConnector, CONNECTION_STATUS } = require("./connector");
const groupListing = require("./ebayGroupListing");
const { GroupListingError } = groupListing;
const { validateOptionGroup, groupImages } = require("./optionGroup");
const { checkBlockedItem } = require("../blockedItems");
const { guardToken, envGate } = require("./connectionHealth");
const { guardedCreate, scanPages } = require("./createGuard");

/** Thrown by EbayConnector.createListing() on any failure. Carries eBay's
 * structured error fields so a caller can branch on `code` and `step`
 * (e.g. step "publish" with an offerId means an unpublished offer already
 * exists on eBay's side and must not be recreated blindly). */
class EbayListingError extends Error {
  constructor(code, message, { statusCode, step, offerId, ebayStatus, ebayBody, retryable = true, missingPermission = null } = {}) {
    super(message);
    this.name = "EbayListingError";
    this.code = code;
    this.statusCode = statusCode || 502;
    this.step = step;
    this.offerId = offerId;
    this.ebayStatus = ebayStatus;
    this.ebayBody = ebayBody;
    this.retryable = retryable;
    this.missingPermission = missingPermission;
  }
}

const EBAY_MEDIA_SCOPE = "https://api.ebay.com/oauth/api_scope/sell.inventory";
const EBAY_TRADING_SCOPE = "https://api.ebay.com/oauth/api_scope";

function extractEbayErrorText(body) {
  if (!body) return "";
  if (typeof body === "string") return body;
  const list = Array.isArray(body.errors) ? body.errors : body.error ? [body.error] : [];
  const parts = [];
  for (const e of list) {
    if (!e) continue;
    if (typeof e === "string") parts.push(e);
    else parts.push([e.errorId, e.message, e.longMessage, e.ShortMessage, e.LongMessage].filter(Boolean).join(": "));
  }
  if (!parts.length && body.error_description) parts.push(body.error_description);
  return parts.join(" | ");
}

function isRetryableHttpStatus(statusCode) {
  const s = Number(statusCode);
  return !Number.isFinite(s) || s === 408 || s === 429 || s >= 500;
}

function localeToContentLanguage(locale) {
  if (!locale || typeof locale !== "string") return "en-US";
  const cleaned = locale.trim().replace(/_/g, "-");
  return /^[a-z]{2}(-[A-Za-z0-9]{2,8})*$/.test(cleaned) ? cleaned : "en-US";
}

function classifyEbayPermissionError(statusCode, body, requiredScope) {
  const text = extractEbayErrorText(body);
  const hasPermissionSignal =
    statusCode === 401 ||
    statusCode === 403 ||
    /\b(insufficient_scope|invalid_scope|access\s+denied|missing\s+scope|permission|not\s+authorized|unauthorized|forbidden|1100)\b/i.test(text);
  if (!hasPermissionSignal) return null;
  return {
    missingPermission: requiredScope,
    retryable: false,
    detail: text || `HTTP ${statusCode}`,
  };
}

// ─────────────────────────────────────────────────────────────
// eBay — native JS against eBay's REST APIs. No Python bridge, no
// Shopify routing.
//   Auth:    OAuth refresh_token grant (user token; app keys alone can't
//            list). Shared EBAY_REFRESH_TOKEN, or a tenant's own token
//            stored by pages/api/channels/ebay/callback.js.
//   Status:  testConnection() refreshes AND makes a read-only Sell
//            Account API call — "connected" means eBay accepted the token
//            against the real seller account, not just a token exchange.
//   Listing: Sell Inventory API — inventory_item -> offer -> publish.
// ─────────────────────────────────────────────────────────────
class EbayConnector extends BaseConnector {
  constructor() {
    super("ebay");
    // In-memory only — never persisted, never logged. Access tokens last
    // ~7200s; refreshing on every listing call would be wasteful and adds
    // an extra round trip to every publish attempt. Keyed per tenantId
    // (plus a "__shared__" slot for the app-owner fallback) so different
    // customers' tokens never collide or leak into each other's requests.
    this._accessTokenCache = {};
  }

  static ENV = ["EBAY_CLIENT_ID", "EBAY_CLIENT_SECRET", "EBAY_REFRESH_TOKEN", "EBAY_ENVIRONMENT"];
  // 5-minute safety margin before the real expiry — never hand out a token
  // that could expire mid-request.
  static TOKEN_EXPIRY_SAFETY_MARGIN_MS = 5 * 60 * 1000;

  async getConnectionStatus() {
    if (!this.hasRequiredEnv(EbayConnector.ENV)) {
      return {
        status: CONNECTION_STATUS.AWAITING_APPROVAL,
        detail: "Awaiting eBay Developer approval. Sync engine (ebay-sync Edge Function) is built and deployed separately — see inventory-sync/DEPLOY.md steps 3-6.",
      };
    }
    return this.testConnection();
  }

  static apiBase() {
    return process.env.EBAY_ENVIRONMENT === "sandbox" ? "https://api.sandbox.ebay.com" : "https://api.ebay.com";
  }

  static mediaApiBase() {
    if (process.env.EBAY_MEDIA_API_BASE) {
      return String(process.env.EBAY_MEDIA_API_BASE).replace(/\/+$/, "");
    }
    return process.env.EBAY_ENVIRONMENT === "sandbox"
      ? "https://apim.sandbox.ebay.com/commerce/media/v1_beta"
      : "https://apim.ebay.com/commerce/media/v1_beta";
  }

  /** Refreshes the shared user token, then makes one read-only Sell Account
   * call (fulfillment policies). Connected only if eBay accepts the token
   * against the real seller account. Creates nothing. */
  async testConnection() {
    let accessToken;
    try {
      accessToken = await this._getAccessToken();
    } catch (err) {
      const hint = err.ebayError === "invalid_grant"
        ? " EBAY_REFRESH_TOKEN is not a valid refresh token for this app — reconnect eBay (Channels page → Connect eBay) to mint a new one."
        : "";
      return { status: CONNECTION_STATUS.CONFIG_REQUIRED, detail: `${err.message}.${hint}` };
    }

    try {
      const res = await fetch(`${EbayConnector.apiBase()}/sell/account/v1/fulfillment_policy?marketplace_id=EBAY_US`, {
        headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },
        signal: AbortSignal.timeout(10_000),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        const e = body?.errors?.[0];
        return {
          status: CONNECTION_STATUS.CONFIG_REQUIRED,
          detail: `Token OK, but Sell Account API returned HTTP ${res.status}${e ? ` (${e.errorId}: ${e.message})` : ""}`,
        };
      }
      const count = body?.fulfillmentPolicies?.length ?? 0;
      return {
        status: CONNECTION_STATUS.CONNECTED,
        detail: `Authenticated to eBay seller account (${count} fulfillment ${count === 1 ? "policy" : "policies"} on EBAY_US)`,
      };
    } catch (err) {
      return {
        status: CONNECTION_STATUS.CONFIG_REQUIRED,
        detail: err.name === "TimeoutError" ? "eBay did not respond within 10s" : `eBay request failed: ${err.message}`,
      };
    }
  }

  /** Same live probe as testConnection(), but against THIS tenant's own
   * stored OAuth connection instead of the shared app-level
   * EBAY_REFRESH_TOKEN — testConnection() alone can never prove a specific
   * customer's eBay account still works, only that the app's own shared
   * credential does. Used by the Connected Accounts page. Never called by
   * testConnection() itself, so the already-live shared-credential path is
   * untouched. */
  async testTenantConnection(tenantId) {
    if (!tenantId) return { status: CONNECTION_STATUS.NOT_CONNECTED, detail: "No tenant to check." };
    let accessToken;
    try {
      accessToken = await this._getAccessToken(tenantId);
    } catch (err) {
      const hint = err.ebayError === "invalid_grant"
        ? " Reconnect eBay to mint a new token."
        : "";
      return { status: CONNECTION_STATUS.CONFIG_REQUIRED, detail: `${err.message}.${hint}` };
    }
    try {
      const res = await fetch(`${EbayConnector.apiBase()}/sell/account/v1/fulfillment_policy?marketplace_id=EBAY_US`, {
        headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },
        signal: AbortSignal.timeout(10_000),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        const e = body?.errors?.[0];
        return {
          status: CONNECTION_STATUS.CONFIG_REQUIRED,
          detail: `Token OK, but Sell Account API returned HTTP ${res.status}${e ? ` (${e.errorId}: ${e.message})` : ""}`,
        };
      }
      const count = body?.fulfillmentPolicies?.length ?? 0;
      return {
        status: CONNECTION_STATUS.CONNECTED,
        detail: `Your eBay account is connected (${count} fulfillment ${count === 1 ? "policy" : "policies"} on EBAY_US)`,
      };
    } catch (err) {
      return {
        status: CONNECTION_STATUS.CONFIG_REQUIRED,
        detail: err.name === "TimeoutError" ? "eBay did not respond within 10s" : `eBay request failed: ${err.message}`,
      };
    }
  }

  /** Fetches and decrypts a TENANT's own eBay refresh token via the
   * service_role-only RPC (see migration 0014). Requires
   * SUPABASE_SERVICE_ROLE_KEY — never exposed to the client, server-only.
   * Returns null if this tenant hasn't connected eBay, so callers can
   * fall back or report a clear "not connected" error rather than crash. */
  async _getTenantRefreshToken(tenantId) {
    if (!tenantId) return null;
    const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!serviceKey) {
      throw new EbayListingError(
        "service_role_key_missing",
        "SUPABASE_SERVICE_ROLE_KEY is not configured — cannot look up a tenant's own eBay connection.",
        { statusCode: 500 },
      );
    }
    const res = await fetch(`${process.env.SUPABASE_URL}/rest/v1/rpc/get_decrypted_marketplace_token`, {
      method: "POST",
      headers: {
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        p_tenant_id: tenantId,
        p_marketplace: "ebay",
        p_environment: process.env.EBAY_ENVIRONMENT === "sandbox" ? "sandbox" : "production",
      }),
    });
    if (!res.ok) {
      throw new EbayListingError(
        "tenant_token_lookup_failed", `Failed to look up tenant's eBay connection (HTTP ${res.status})`,
        { statusCode: 502 },
      );
    }
    const token = await res.json();
    return token || null; // RPC returns null (as JSON `null`) when not connected
  }

  /** Cached OAuth access token for createListing(). Separate from
   * testConnection() above — that method is a status probe and must not
   * change behavior for it. Never logs, never returns the token itself to
   * a caller outside this class.
   *
   * When `tenantId` is given, uses THAT tenant's own connected eBay
   * account (via _getTenantRefreshToken) instead of the shared
   * EBAY_REFRESH_TOKEN — this is the fix for a real bug found by security
   * review: without this, every tenant's "connected" eBay account was
   * decorative, and listings were silently created under the app owner's
   * shared account regardless of which customer initiated them. Cache key
   * includes tenantId so different tenants' tokens never collide. */
  /** Tenant access token with health tracking (lib/channels/connectionHealth.js). */
  async _getAccessToken(tenantId, analyticsOnly = false, forceRefresh = false) {
    return guardToken({ platform: "ebay", tenantId, load: () => this._loadAccessToken(tenantId, analyticsOnly, forceRefresh) });
  }

  async _loadAccessToken(tenantId, analyticsOnly = false, forceRefresh = false) {
    const now = Date.now();
    const cacheKey = analyticsOnly ? `analytics:${tenantId}` : tenantId || "__shared__";
    if (!forceRefresh && this._accessTokenCache?.[cacheKey] && now < this._accessTokenCache[cacheKey].expiresAt) {
      return this._accessTokenCache[cacheKey].token;
    }
    this._accessTokenCache = this._accessTokenCache || {};

    let refreshToken = process.env.EBAY_REFRESH_TOKEN;
    if (tenantId) {
      const tenantToken = await this._getTenantRefreshToken(tenantId);
      if (!tenantToken) {
        throw new EbayListingError(
          "ebay_not_connected",
          "This account hasn't connected eBay yet.",
          { statusCode: 409 },
        );
      }
      refreshToken = tenantToken;
    }

    const url = process.env.EBAY_ENVIRONMENT === "sandbox"
      ? "https://api.sandbox.ebay.com/identity/v1/oauth2/token"
      : "https://api.ebay.com/identity/v1/oauth2/token";
    const auth = Buffer.from(`${process.env.EBAY_CLIENT_ID}:${process.env.EBAY_CLIENT_SECRET}`).toString("base64");

    let res;
    try {
      res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", Authorization: `Basic ${auth}` },
        body: new URLSearchParams({
          grant_type: "refresh_token",
          refresh_token: refreshToken,
          // Keep analytics separate so old listing grants still work.
          // Otherwise send no scope: eBay then returns every scope the seller
          // already approved. Asking for more than was approved fails with
          // invalid_scope and stops stock sync until a reconnect.
          ...(analyticsOnly ? { scope: "https://api.ebay.com/oauth/api_scope/sell.analytics.readonly" } : {}),
        }),
        signal: AbortSignal.timeout(10_000),
      });
    } catch (err) {
      throw new EbayListingError(
        "token_refresh_failed",
        err.name === "TimeoutError"
          ? "eBay did not respond within 10s while refreshing the access token"
          : `eBay token refresh failed: ${err.message}`,
        { statusCode: 502 },
      );
    }

    if (!res.ok) {
      // eBay's OAuth errors are safe to surface (error code + description, no token material).
      const errBody = await res.json().catch(() => null);
      const err = new EbayListingError(
        "token_refresh_failed",
        `eBay token refresh returned HTTP ${res.status}${errBody?.error ? ` (${errBody.error}: ${errBody.error_description})` : ""}`,
        { statusCode: res.status },
      );
      err.ebayError = errBody?.error;
      throw err;
    }

    const body = await res.json();
    if (!body.access_token) {
      throw new EbayListingError(
        "token_refresh_failed",
        "eBay token refresh succeeded but returned no access_token",
        { statusCode: 502 },
      );
    }

    const expiresInMs = (body.expires_in || 7200) * 1000;
    this._accessTokenCache[cacheKey] = {
      token: body.access_token,
      expiresAt: now + expiresInMs - EbayConnector.TOKEN_EXPIRY_SAFETY_MARGIN_MS,
    };

    return body.access_token;
  }

  /**
   * Create (and optionally publish) an eBay listing via direct calls to
   * eBay's Sell Inventory API — no external bridge service. Three-step
   * flow: PUT inventory_item, POST offer, POST offer/{id}/publish.
   *
   * @param {object} product  sku, title, description, price, category_id,
   *   quantity, condition (eBay enum, e.g. "NEW"), image_urls (string[]),
   *   condition_descriptors ({name, values}[] of eBay ids, trading cards only),
   *   marketplace_id (default "EBAY_US"), currency (default "USD"), aspects
   *   (object of string[] values, optional).
   * @param {object} policies fulfillment_policy_id, payment_policy_id,
   *   return_policy_id, merchant_location_key. All four required to reach
   *   the offer step, no defaults — eBay rejects an offer without them.
   * @param {object} [options]
   * @param {boolean} [options.dryRun=true] Defaults to true — returns the
   *   three request payloads without calling eBay at all.
   * @param {string} [options.confirm] Must be exactly "PUBLISH_LIVE" to
   *   actually publish the offer (step 3). With dryRun:false but no
   *   confirm, steps 1-2 run for real (a real but unpublished offer is
   *   created) and step 3 is skipped — matches the old bridge's safety
   *   contract, so a caller can create a draft without risking a live
   *   listing by forgetting one flag.
   * @param {string} [options.tenantId] Resolved server-side from the
   *   caller's own session — NEVER accept directly from client input.
   * @param {boolean} [options.updateResumedOffer=false] When an unpublished offer
   *   from an earlier try is resumed, replace its contents with this product first.
   * @returns {Promise<object>}
   * @throws {EbayListingError}
   */
  /** Live create runs lookup-before-create with 3 tries and backoff (lib/channels/createGuard.js). Dry runs and unconfigured calls are unchanged. */
  async createListing(product, policies, options = {}) {
    if ((options.dryRun ?? true) || !product?.sku || !product?.title) {
      return this._createListingNow(product, policies, options);
    }
    const outcome = await guardedCreate({
      findExisting: () => this._findExistingOffer(product, options),
      create: (resume) => this._createListingNow(product, policies, { ...options, resumeOfferId: resume?.offerId || null }),
      sleep: options.sleep,
    });
    return { ...outcome.value, reused: outcome.reused, attempts: outcome.attempts };
  }

  /** Offers already on this SKU. A published one is reused; an unpublished one is resumed (no second offer POST). */
  async _findExistingOffer(product, options) {
    const accessToken = await this._getAccessToken(options.tenantId);
    const marketplaceId = product.marketplace_id || "EBAY_US";
    let res;
    try {
      res = await fetch(`${EbayConnector.apiBase()}/sell/inventory/v1/offer?sku=${encodeURIComponent(product.sku)}&marketplace_id=${encodeURIComponent(marketplaceId)}`, {
        headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },
        signal: AbortSignal.timeout(15_000),
      });
    } catch (err) {
      throw new EbayListingError("lookup_failed", `eBay offer lookup failed: ${err.message}`, { statusCode: 502, step: "lookup" });
    }
    const body = await res.json().catch(() => null);
    // eBay answers a SKU that has no offer yet with 404 "This Offer is not available", not an empty list.
    if (res.status === 404 && body?.errors?.some((e) => Number(e.errorId) === 25713)) return null;
    if (!res.ok) {
      throw new EbayListingError("lookup_failed", `eBay offer lookup failed (HTTP ${res.status})`, { statusCode: res.status, step: "lookup", ebayBody: body });
    }
    const offers = Array.isArray(body?.offers) ? body.offers : [];
    const live = offers.find((o) => o.status === "PUBLISHED" && o.listing?.listingId);
    if (live) {
      return {
        live: true,
        offerId: live.offerId,
        result: { ok: true, dry_run: false, published: true, sku: product.sku, offerId: live.offerId, listingId: live.listing.listingId, url: `https://www.ebay.com/itm/${live.listing.listingId}`, reused: true },
      };
    }
    const unpublished = offers.find((o) => o.offerId);
    return unpublished ? { live: false, offerId: unpublished.offerId } : null;
  }

  async _createListingNow(product, policies, options = {}) {
    const { dryRun = true, confirm, tenantId, resumeOfferId, updateResumedOffer = false } = options;

    if (!product?.sku || !product?.title) {
      throw new EbayListingError("missing_fields", "product.sku and product.title are required", { statusCode: 400 });
    }
    const blocked = checkBlockedItem(product);
    if (blocked.blocked) {
      throw new EbayListingError("blocked_item", blocked.reason, { statusCode: 403, step: "blocked_check" });
    }

    const marketplaceId = product.marketplace_id || "EBAY_US";
    const currency = product.currency || "USD";

    const inventoryItemBody = {
      condition: product.condition || "NEW",
      ...(product.condition_descriptors?.length ? { conditionDescriptors: product.condition_descriptors } : {}),
      product: {
        title: product.title,
        description: product.description || "",
        ...(product.aspects ? { aspects: product.aspects } : {}),
        ...(product.image_urls?.length ? { imageUrls: product.image_urls } : {}),
      },
      availability: {
        shipToLocationAvailability: { quantity: product.quantity ?? 1 },
      },
    };

    const offerBody = {
      sku: product.sku,
      marketplaceId,
      format: "FIXED_PRICE",
      availableQuantity: product.quantity ?? 1,
      categoryId: product.category_id,
      listingDescription: product.description || product.title,
      listingPolicies: {
        fulfillmentPolicyId: policies?.fulfillment_policy_id,
        paymentPolicyId: policies?.payment_policy_id,
        returnPolicyId: policies?.return_policy_id,
      },
      pricingSummary: { price: { value: String(product.price ?? "0.00"), currency } },
      merchantLocationKey: policies?.merchant_location_key,
    };

    if (dryRun) {
      const apiBase = EbayConnector.apiBase();
      // Everything eBay requires before an offer can be created or published.
      const missing = [
        ["product.category_id", product.category_id],
        ["product.price", product.price],
        ["policies.fulfillment_policy_id", policies?.fulfillment_policy_id],
        ["policies.payment_policy_id", policies?.payment_policy_id],
        ["policies.return_policy_id", policies?.return_policy_id],
        ["policies.merchant_location_key", policies?.merchant_location_key],
      ].filter(([, v]) => v === undefined || v === null || v === "").map(([k]) => k);
      return {
        ok: true,
        dry_run: true,
        published: false,
        ready_for_live: missing.length === 0,
        missing,
        payloads: { inventory_item: inventoryItemBody, offer: offerBody },
        would_call: [
          `PUT ${apiBase}/sell/inventory/v1/inventory_item/${encodeURIComponent(product.sku)}`,
          `POST ${apiBase}/sell/inventory/v1/offer`,
          `POST ${apiBase}/sell/inventory/v1/offer/{offerId}/publish (only with confirm: "PUBLISH_LIVE")`,
        ],
      };
    }

    if (!policies?.fulfillment_policy_id || !policies?.payment_policy_id || !policies?.return_policy_id || !policies?.merchant_location_key) {
      throw new EbayListingError(
        "missing_fields",
        "fulfillment_policy_id, payment_policy_id, return_policy_id, and merchant_location_key are all required for a live offer.",
        { statusCode: 400 },
      );
    }

    const accessToken = await this._getAccessToken(tenantId);
    const apiBase = process.env.EBAY_ENVIRONMENT === "sandbox" ? "https://api.sandbox.ebay.com" : "https://api.ebay.com";
    const authHeaders = {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
      "Content-Language": "en-US",
      "Accept-Language": "en-US",
    };

    let invRes;
    try {
      invRes = await fetch(`${apiBase}/sell/inventory/v1/inventory_item/${encodeURIComponent(product.sku)}`, {
        method: "PUT",
        headers: authHeaders,
        body: JSON.stringify(inventoryItemBody),
        signal: AbortSignal.timeout(15_000),
      });
    } catch (err) {
      throw new EbayListingError("request_failed", `eBay inventory_item request failed: ${err.message}`, { statusCode: 502, step: "inventory_item" });
    }
    if (!invRes.ok) {
      const errBody = await invRes.json().catch(() => null);
      throw new EbayListingError(
        "inventory_item_failed",
        `eBay inventory_item creation failed (HTTP ${invRes.status}): ${JSON.stringify(errBody?.errors || errBody)}`,
        { statusCode: invRes.status, step: "inventory_item", ebayBody: errBody },
      );
    }

    let offerId = resumeOfferId || null;
    if (offerId && updateResumedOffer) {
      // The unpublished offer is from an earlier try and may hold an old price, category or policy.
      const { sku: _sku, marketplaceId: _market, format: _format, ...offerUpdate } = offerBody;
      let updateRes;
      try {
        updateRes = await fetch(`${apiBase}/sell/inventory/v1/offer/${offerId}`, {
          method: "PUT", headers: authHeaders, body: JSON.stringify(offerUpdate), signal: AbortSignal.timeout(15_000),
        });
      } catch (err) {
        throw new EbayListingError("request_failed", `eBay offer update failed: ${err.message}`, { statusCode: 502, step: "offer", offerId });
      }
      if (!updateRes.ok) {
        const errBody = await updateRes.json().catch(() => null);
        throw new EbayListingError("offer_update_failed", `eBay offer update failed (HTTP ${updateRes.status}): ${JSON.stringify(errBody?.errors || errBody)}`, { statusCode: updateRes.status, step: "offer", offerId, ebayBody: errBody });
      }
    }
    if (!offerId) {
      let offerRes;
      try {
        offerRes = await fetch(`${apiBase}/sell/inventory/v1/offer`, {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify(offerBody),
          signal: AbortSignal.timeout(15_000),
        });
      } catch (err) {
        throw new EbayListingError("request_failed", `eBay offer request failed: ${err.message}`, { statusCode: 502, step: "offer" });
      }
      const offerData = await offerRes.json().catch(() => null);
      if (!offerRes.ok || !offerData?.offerId) {
        throw new EbayListingError(
          "offer_creation_failed",
          `eBay offer creation failed (HTTP ${offerRes.status}): ${JSON.stringify(offerData?.errors || offerData)}`,
          { statusCode: offerRes.status, step: "offer", ebayBody: offerData },
        );
      }
      offerId = offerData.offerId;
    }

    if (confirm !== "PUBLISH_LIVE") {
      return { ok: true, dry_run: false, published: false, sku: product.sku, offerId, note: "Offer created but not published — pass confirm: \"PUBLISH_LIVE\" to go live." };
    }

    let pubRes;
    try {
      pubRes = await fetch(`${apiBase}/sell/inventory/v1/offer/${offerId}/publish`, {
        method: "POST",
        headers: authHeaders,
        signal: AbortSignal.timeout(15_000),
      });
    } catch (err) {
      throw new EbayListingError("request_failed", `eBay publish request failed: ${err.message}`, { statusCode: 502, step: "publish", offerId });
    }
    const pubData = await pubRes.json().catch(() => null);
    if (!pubRes.ok || !pubData?.listingId) {
      throw new EbayListingError(
        "publish_failed",
        `eBay publish failed (HTTP ${pubRes.status}): ${JSON.stringify(pubData?.errors || pubData)}`,
        { statusCode: pubRes.status, step: "publish", offerId, ebayBody: pubData },
      );
    }

    return { ok: true, dry_run: false, published: true, sku: product.sku, offerId, listingId: pubData.listingId, url: `https://www.ebay.com/itm/${pubData.listingId}` };
  }

  /** Read existing offers for this SKU so a repeated draft save reuses the
   * existing unpublished offer instead of creating a duplicate. */
  async getOffersForSku(sku, { tenantId, fetchImpl = fetch, marketplaceId = "EBAY_US" } = {}) {
    if (!sku) throw new EbayListingError("missing_fields", "SKU is required to find eBay offers.", { statusCode: 400 });
    const token = await this._getAccessToken(tenantId);
    const base = EbayConnector.apiBase();
    const query = new URLSearchParams({ sku: String(sku), marketplace_id: marketplaceId });
    const response = await fetchImpl(`${base}/sell/inventory/v1/offer?${query}`, {
      method: "GET",
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      signal: AbortSignal.timeout(15_000),
    });
    const body = await response.json().catch(() => null);
    if (!response.ok) {
      throw new EbayListingError("offers_lookup_failed", `eBay could not check saved offers (HTTP ${response.status}).`, { statusCode: response.status, step: "offers_lookup", ebayBody: body });
    }
    return Array.isArray(body?.offers) ? body.offers : [];
  }

  /** Replace one inventory item through the shared eBay connector/token flow. */
  async createOrReplaceInventoryItem(sku, inventoryItem, { tenantId, fetchImpl = fetch } = {}) {
    if (!sku || !inventoryItem) throw new EbayListingError("missing_fields", "SKU and inventory item details are required.", { statusCode: 400 });
    const blocked = checkBlockedItem({ sku, ...inventoryItem });
    if (blocked.blocked) {
      throw new EbayListingError("blocked_item", blocked.reason, { statusCode: 403, step: "blocked_check" });
    }
    const token = await this._getAccessToken(tenantId);
    const base = EbayConnector.apiBase();
    const contentLanguage = localeToContentLanguage(inventoryItem.locale);
    const response = await fetchImpl(`${base}/sell/inventory/v1/inventory_item/${encodeURIComponent(sku)}`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "Content-Language": contentLanguage },
      body: JSON.stringify(inventoryItem),
      signal: AbortSignal.timeout(15_000),
    });
    const body = response.status === 204 ? null : await response.json().catch(() => null);
    if (!response.ok) {
      const perm = classifyEbayPermissionError(response.status, body, EBAY_MEDIA_SCOPE);
      throw new EbayListingError(
        "inventory_item_failed",
        `eBay could not save the card details (HTTP ${response.status}): ${extractEbayErrorText(body) || "Unknown eBay error"}`,
        {
          statusCode: response.status,
          step: "inventory_item",
          ebayBody: body,
          retryable: perm ? false : isRetryableHttpStatus(response.status),
          ...(perm ? { missingPermission: perm.missingPermission } : {}),
        }
      );
    }
    return { sku: String(sku), statusCode: response.status };
  }

  /** Create a single unpublished Inventory API offer through the shared connector. */
  async createOffer(offer, { tenantId, fetchImpl = fetch } = {}) {
    if (!offer?.sku) throw new EbayListingError("missing_fields", "SKU is required to create an eBay offer.", { statusCode: 400 });
    const token = await this._getAccessToken(tenantId);
    const base = EbayConnector.apiBase();
    const response = await fetchImpl(`${base}/sell/inventory/v1/offer`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "Content-Language": "en-US" },
      body: JSON.stringify(offer),
      signal: AbortSignal.timeout(15_000),
    });
    const body = await response.json().catch(() => null);
    if (!response.ok || !body?.offerId) {
      throw new EbayListingError("offer_creation_failed", `eBay could not save the unpublished offer (HTTP ${response.status}).`, { statusCode: response.status, step: "offer", ebayBody: body });
    }
    return body;
  }

  // ── Group listings ─────────────────────────────────────────────────────
  // ONE listing covering several inventory items, through this same connector, the same
  // tenant token and the same gates as createListing(): dry run by default, and live only
  // with confirm "PUBLISH_LIVE". The Inventory API behind createListing() cannot carry
  // variations, so the group payload is an AddFixedPriceItem XML built by
  // lib/channels/ebayGroupListing.js and sent through eBay's Trading API — still one
  // posting path, not a second system.
  //
  // Live sequence: verify (validates, creates nothing) -> add the listing. Ending the
  // members' old listings is deliberately NOT done here: the caller links the products to
  // the new listing first and only then ends the olds, so a failed link can never leave
  // stock pointing at a listing that is already gone.
  async createGroupListing(group, policies = {}, options = {}) {
    const { dryRun = true, confirm, tenantId, fetchImpl = fetch, resolvePolicies } = options;
    const check = groupListing.validateGroup(group);
    if (!check.ok) throw new GroupListingError("invalid_group", check.errors.join("; "), { statusCode: 400 });
    const normalized = check.normalized;

    if (dryRun) return groupListing.previewGroupPost(normalized, policies || {});
    if (confirm !== groupListing.LIVE_CONFIRM) {
      const preview = groupListing.previewGroupPost(normalized, policies || {});
      return {
        ok: true,
        dry_run: false,
        published: false,
        note: `Nothing was posted — pass confirm: "${groupListing.LIVE_CONFIRM}" to go live.`,
        plan: preview.plan,
      };
    }

    // Policies and the item's location are read from the seller's own eBay account at post
    // time, so nothing guessed (and no stale copy from the browser) reaches eBay.
    const token = await this._getAccessToken(tenantId);
    const resolve = resolvePolicies || require("../ebayPublishInputs").resolvePolicies;
    const account = await resolve(token);
    const itemXml = groupListing.buildItemXml(normalized, account, account);

    // 1. Verify: eBay checks the whole payload without creating anything.
    await groupListing.tradingRequest({ fetchImpl, token, callName: "VerifyAddFixedPriceItem", innerXml: itemXml });
    // 2. Create the one listing (with its choices, or as one lot).
    const response = await groupListing.tradingRequest({ fetchImpl, token, callName: "AddFixedPriceItem", innerXml: itemXml });
    const listingId = response.ItemID != null ? String(response.ItemID) : null;
    if (!listingId) {
      throw new GroupListingError("no_listing_id", "eBay accepted the listing but returned no item id", { statusCode: 502, step: "AddFixedPriceItem" });
    }
    const plan = groupListing.previewGroupPost(normalized, policies || {}).plan;
    return { ok: true, dry_run: false, published: true, listingId, url: `https://www.ebay.com/itm/${listingId}`, plan };
  }

  /** Ends one old single-item eBay listing (EndFixedPriceItem). Used by the caller only
   * after the members are safely linked to the new group listing. `fetchImpl` is injectable
   * so tests never touch the real eBay. */
  async endListing(tenantId, listingId, options = {}) {
    const { fetchImpl = fetch } = options;
    const token = await this._getAccessToken(tenantId);
    await groupListing.tradingRequest({
      fetchImpl,
      token,
      callName: "EndFixedPriceItem",
      innerXml: `<ItemID>${Number(listingId)}</ItemID><EndingReason>NotAvailable</EndingReason>`,
    });
    return { ok: true, listingId: String(listingId) };
  }

  // ── Media API (Video) & Listing Video Attachment ──────────────────────
  // Official eBay Media API: createVideo -> uploadVideo -> getVideo.
  // Official listing APIs: Inventory API (getInventoryItem / createOrReplaceInventoryItem)
  // or Trading API (GetItem / ReviseFixedPriceItem) matching how the listing was created.

  async createVideo({ title, size, description = "", classification = "ITEM" }, { tenantId, fetchImpl = fetch } = {}) {
    const cleanTitle = String(title || "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 100);
    const byteSize = Number(size);
    if (!cleanTitle || !Number.isInteger(byteSize) || byteSize <= 0) {
      throw new EbayListingError("invalid_video_metadata", "Video title and exact byte size are required.", {
        statusCode: 400,
        step: "create_video",
        retryable: false,
      });
    }
    const token = await this._getAccessToken(tenantId);
    const payload = {
      title: cleanTitle,
      size: byteSize,
      classification: classification || "ITEM",
      ...(description ? { description: String(description).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 300) } : {}),
    };

    let res;
    try {
      res = await fetchImpl(`${EbayConnector.mediaApiBase()}/video`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(20_000),
      });
    } catch (err) {
      throw new EbayListingError("request_failed", `eBay createVideo request failed: ${err.message}`, {
        statusCode: 502,
        step: "create_video",
      });
    }

    const body = await res.json().catch(() => null);
    if (!res.ok) {
      const perm = classifyEbayPermissionError(res.status, body, EBAY_MEDIA_SCOPE);
      if (perm) {
        throw new EbayListingError(
          "missing_permission",
          `eBay refused video creation because the account is missing permission ${perm.missingPermission}. Reconnect eBay with this permission and do not retry until reconnected.`,
          { statusCode: res.status, step: "create_video", ebayBody: body, retryable: false, missingPermission: perm.missingPermission }
        );
      }
      throw new EbayListingError(
        "create_video_failed",
        `eBay createVideo failed (HTTP ${res.status}): ${extractEbayErrorText(body) || "Unknown eBay error"}`,
        { statusCode: res.status, step: "create_video", ebayBody: body, retryable: isRetryableHttpStatus(res.status) }
      );
    }

    const location = typeof res.headers?.get === "function" ? res.headers.get("location") || res.headers.get("Location") : res.headers?.location || res.headers?.Location || null;
    const fromLocation = location ? String(location).replace(/\/+$/, "").split("/").pop() : null;
    const videoId = body?.videoId || fromLocation || null;
    if (!videoId) {
      throw new EbayListingError("missing_video_id", "eBay createVideo succeeded but did not return a video_id in the Location header.", {
        statusCode: 502,
        step: "create_video",
        ebayBody: body,
      });
    }
    return { videoId: String(videoId), location, statusCode: res.status };
  }

  async uploadVideo(videoId, videoBuffer, { tenantId, fetchImpl = fetch, expectedSize } = {}) {
    if (!videoId) {
      throw new EbayListingError("missing_video_id", "videoId is required to upload video bytes.", {
        statusCode: 400,
        step: "upload_video",
        retryable: false,
      });
    }
    if (!Buffer.isBuffer(videoBuffer) || videoBuffer.length === 0) {
      throw new EbayListingError("invalid_video_bytes", "Non-empty binary video data is required.", {
        statusCode: 400,
        step: "upload_video",
        retryable: false,
      });
    }
    if (expectedSize != null && videoBuffer.length !== Number(expectedSize)) {
      throw new EbayListingError(
        "video_size_mismatch",
        `Video byte size (${videoBuffer.length}) does not match the size declared to eBay (${expectedSize}).`,
        { statusCode: 400, step: "upload_video", retryable: false }
      );
    }
    const token = await this._getAccessToken(tenantId);

    let res;
    try {
      res = await fetchImpl(`${EbayConnector.mediaApiBase()}/video/${encodeURIComponent(videoId)}/upload`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/octet-stream",
          "Content-Length": String(videoBuffer.length),
        },
        body: videoBuffer,
        signal: AbortSignal.timeout(120_000),
      });
    } catch (err) {
      throw new EbayListingError("upload_timeout_or_network", `eBay uploadVideo did not finish cleanly: ${err.message}`, {
        statusCode: 504,
        step: "upload_video",
      });
    }

    const body = res.status === 204 ? null : await res.json().catch(() => null);
    if (!res.ok) {
      const perm = classifyEbayPermissionError(res.status, body, EBAY_MEDIA_SCOPE);
      if (perm) {
        throw new EbayListingError(
          "missing_permission",
          `eBay refused video upload because the account is missing permission ${perm.missingPermission}. Reconnect eBay with this permission.`,
          { statusCode: res.status, step: "upload_video", ebayBody: body, retryable: false, missingPermission: perm.missingPermission }
        );
      }
      throw new EbayListingError(
        "upload_video_failed",
        `eBay uploadVideo failed (HTTP ${res.status}): ${extractEbayErrorText(body) || "Unknown eBay error"}`,
        { statusCode: res.status, step: "upload_video", ebayBody: body, retryable: isRetryableHttpStatus(res.status) }
      );
    }

    return { videoId: String(videoId), uploadedBytes: videoBuffer.length, statusCode: res.status };
  }

  async getVideo(videoId, { tenantId, fetchImpl = fetch } = {}) {
    if (!videoId) {
      throw new EbayListingError("missing_video_id", "videoId is required to check video status.", {
        statusCode: 400,
        step: "get_video",
        retryable: false,
      });
    }
    const token = await this._getAccessToken(tenantId);

    let res;
    try {
      res = await fetchImpl(`${EbayConnector.mediaApiBase()}/video/${encodeURIComponent(videoId)}`, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/json",
        },
        signal: AbortSignal.timeout(15_000),
      });
    } catch (err) {
      throw new EbayListingError("request_failed", `eBay getVideo request failed: ${err.message}`, {
        statusCode: 502,
        step: "get_video",
      });
    }

    const body = await res.json().catch(() => null);
    if (!res.ok) {
      const perm = classifyEbayPermissionError(res.status, body, EBAY_MEDIA_SCOPE);
      if (perm) {
        throw new EbayListingError(
          "missing_permission",
          `eBay refused video status check because the account is missing permission ${perm.missingPermission}. Reconnect eBay with this permission.`,
          { statusCode: res.status, step: "get_video", ebayBody: body, retryable: false, missingPermission: perm.missingPermission }
        );
      }
      throw new EbayListingError(
        "get_video_failed",
        `eBay getVideo failed (HTTP ${res.status}): ${extractEbayErrorText(body) || "Unknown eBay error"}`,
        { statusCode: res.status, step: "get_video", ebayBody: body, retryable: isRetryableHttpStatus(res.status) }
      );
    }

    return {
      videoId: String(body?.videoId || videoId),
      status: String(body?.status || "UNKNOWN"),
      statusMessage: body?.statusMessage || null,
      playList: Array.isArray(body?.playList) ? body.playList : [],
      duration: body?.duration ?? null,
      size: body?.size ?? null,
    };
  }

  async getInventoryItem(sku, { tenantId, fetchImpl = fetch } = {}) {
    if (!sku) {
      throw new EbayListingError("missing_fields", "SKU is required to read an Inventory API item.", {
        statusCode: 400,
        step: "get_inventory_item",
        retryable: false,
      });
    }
    const token = await this._getAccessToken(tenantId);
    const res = await fetchImpl(`${EbayConnector.apiBase()}/sell/inventory/v1/inventory_item/${encodeURIComponent(sku)}`, {
      method: "GET",
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json", "Accept-Language": "en-US" },
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status === 404) return null;
    const body = await res.json().catch(() => null);
    if (!res.ok) {
      const perm = classifyEbayPermissionError(res.status, body, EBAY_MEDIA_SCOPE);
      if (perm) {
        throw new EbayListingError(
          "missing_permission",
          `eBay refused reading this listing because the account is missing permission ${perm.missingPermission}. Reconnect eBay with this permission.`,
          { statusCode: res.status, step: "get_inventory_item", ebayBody: body, retryable: false, missingPermission: perm.missingPermission }
        );
      }
      throw new EbayListingError(
        "inventory_item_read_failed",
        `eBay could not read inventory item ${sku} (HTTP ${res.status}): ${extractEbayErrorText(body) || "Unknown eBay error"}`,
        { statusCode: res.status, step: "get_inventory_item", ebayBody: body }
      );
    }
    return body;
  }

  async getOffer(offerId, { tenantId, fetchImpl = fetch } = {}) {
    if (!offerId) return null;
    const token = await this._getAccessToken(tenantId);
    const res = await fetchImpl(`${EbayConnector.apiBase()}/sell/inventory/v1/offer/${encodeURIComponent(offerId)}`, {
      method: "GET",
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json", "Accept-Language": "en-US" },
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status === 404) return null;
    const body = await res.json().catch(() => null);
    if (!res.ok) {
      const perm = classifyEbayPermissionError(res.status, body, EBAY_MEDIA_SCOPE);
      if (perm) {
        throw new EbayListingError(
          "missing_permission",
          `eBay refused reading this offer because the account is missing permission ${perm.missingPermission}. Reconnect eBay with this permission.`,
          { statusCode: res.status, step: "get_offer", ebayBody: body, retryable: false, missingPermission: perm.missingPermission }
        );
      }
      throw new EbayListingError(
        "offer_read_failed",
        `eBay could not read offer ${offerId} (HTTP ${res.status}): ${extractEbayErrorText(body) || "Unknown eBay error"}`,
        { statusCode: res.status, step: "get_offer", ebayBody: body }
      );
    }
    return body;
  }

  async getTradingItem(listingId, { tenantId, fetchImpl = fetch, tradingUrl } = {}) {
    if (!listingId) {
      throw new EbayListingError("missing_fields", "eBay listing ID is required for GetItem.", {
        statusCode: 400,
        step: "GetItem",
        retryable: false,
      });
    }
    const token = await this._getAccessToken(tenantId);
    try {
      const response = await groupListing.tradingRequest({
        fetchImpl,
        token,
        callName: "GetItem",
        tradingUrl,
        innerXml: `<ItemID>${groupListing.escapeXml(listingId)}</ItemID><DetailLevel>ReturnAll</DetailLevel><IncludeItemSpecifics>true</IncludeItemSpecifics>`,
      });
      return response.Item || null;
    } catch (err) {
      const perm = classifyEbayPermissionError(err.statusCode, err.message, EBAY_TRADING_SCOPE);
      if (perm) {
        throw new EbayListingError(
          "missing_permission",
          `eBay refused reading this Trading API listing because the account is missing permission ${perm.missingPermission}. Reconnect eBay with this permission.`,
          { statusCode: err.statusCode || 403, step: "GetItem", retryable: false, missingPermission: perm.missingPermission }
        );
      }
      throw err;
    }
  }

  /**
   * Attaches ONE videoId to an existing Trading API FixedPriceItem listing using
   * ReviseFixedPriceItem, sending ONLY ItemID and VideoDetails.VideoID so no
   * title, price, quantity, photos, description, or policies are touched.
   */
  async reviseTradingItemVideo(listingId, videoId, { tenantId, fetchImpl = fetch, tradingUrl } = {}) {
    if (!listingId || !videoId) {
      throw new EbayListingError("missing_fields", "listingId and videoId are required.", {
        statusCode: 400,
        step: "ReviseFixedPriceItem",
        retryable: false,
      });
    }
    const token = await this._getAccessToken(tenantId);
    try {
      const response = await groupListing.tradingRequest({
        fetchImpl,
        token,
        callName: "ReviseFixedPriceItem",
        tradingUrl,
        innerXml:
          `<Item>` +
          `<ItemID>${groupListing.escapeXml(listingId)}</ItemID>` +
          `<VideoDetails><VideoID>${groupListing.escapeXml(videoId)}</VideoID></VideoDetails>` +
          `</Item>`,
      });
      return { listingId: String(listingId), videoId: String(videoId), ack: response.Ack || "Success" };
    } catch (err) {
      const perm = classifyEbayPermissionError(err.statusCode, err.message, EBAY_TRADING_SCOPE);
      if (perm) {
        throw new EbayListingError(
          "missing_permission",
          `eBay refused updating this Trading API listing because the account is missing permission ${perm.missingPermission}. Reconnect eBay with this permission.`,
          { statusCode: err.statusCode || 403, step: "ReviseFixedPriceItem", retryable: false, missingPermission: perm.missingPermission }
        );
      }
      if (err && err.retryable === undefined) {
        err.retryable = isRetryableHttpStatus(err.statusCode);
      }
      throw err;
    }
  }

  /**
   * Removes VideoDetails from a Trading API FixedPriceItem listing during a safe
   * rollback, sending ONLY ItemID and DeletedField=Item.VideoDetails so no title,
   * price, quantity, photos, description, or policies are ever touched.
   */
  async deleteTradingItemVideo(listingId, { tenantId, fetchImpl = fetch, tradingUrl } = {}) {
    if (!listingId) {
      throw new EbayListingError("missing_fields", "listingId is required.", {
        statusCode: 400,
        step: "ReviseFixedPriceItem",
        retryable: false,
      });
    }
    const token = await this._getAccessToken(tenantId);
    try {
      const response = await groupListing.tradingRequest({
        fetchImpl,
        token,
        callName: "ReviseFixedPriceItem",
        tradingUrl,
        innerXml:
          `<Item><ItemID>${groupListing.escapeXml(listingId)}</ItemID></Item>` +
          `<DeletedField>Item.VideoDetails</DeletedField>`,
      });
      return { listingId: String(listingId), deletedVideo: true, ack: response.Ack || "Success" };
    } catch (err) {
      const perm = classifyEbayPermissionError(err.statusCode, err.message, EBAY_TRADING_SCOPE);
      if (perm) {
        throw new EbayListingError(
          "missing_permission",
          `eBay refused rolling back this Trading API listing video because the account is missing permission ${perm.missingPermission}.`,
          { statusCode: err.statusCode || 403, step: "ReviseFixedPriceItem", retryable: false, missingPermission: perm.missingPermission }
        );
      }
      throw err;
    }
  }
}

/** Thrown by EtsyConnector.createListing() on any failure. Mirrors
 * EbayListingError's shape (code/step/listingId instead of offerId) so
 * callers can branch consistently across both connectors. `listingId` is
 * set as soon as a draft exists on Etsy's side — unlike eBay's offer_id,
 * this means a caller can resume (add missing images, retry activation)
 * instead of creating a duplicate draft. */
class EtsyListingError extends Error {
  constructor(code, message, { statusCode, step, listingId, etsyStatus, etsyBody } = {}) {
    super(message);
    this.name = "EtsyListingError";
    this.code = code;
    this.statusCode = statusCode || 502;
    this.step = step;
    this.listingId = listingId;
    this.etsyStatus = etsyStatus;
    this.etsyBody = etsyBody;
  }
}

// ─────────────────────────────────────────────────────────────
// Etsy — Open API v3, OAuth 2.0 + PKCE (public-client style — the token
// exchange has no client_secret in the request body, unlike eBay's
// confidential-client Basic-auth exchange; the code_verifier proves the
// request came from the browser that started the flow instead).
// Docs: https://developers.etsy.com/documentation
//
// createListing() does NOT reimplement Etsy's listing API here — that
// logic lives in lib/etsy_listing.py (canonical client, see CLAUDE.md),
// called through the same internal Python bridge service used for eBay
// (scripts/listing_service.py, localhost only, /etsy/create-listing).
// ─────────────────────────────────────────────────────────────
class EtsyConnector extends BaseConnector {
  static ENV = ["ETSY_KEYSTRING", "ETSY_SHARED_SECRET", "ETSY_REDIRECT_URI"];
  static OAUTH_SCOPES = "listings_r listings_w transactions_r shops_r";
  static API_BASE = "https://openapi.etsy.com/v3/application";
  static LISTING_SERVICE_URL = process.env.ETSY_LISTING_SERVICE_URL || process.env.EBAY_LISTING_SERVICE_URL || "http://127.0.0.1:8791";
  static TOKEN_EXPIRY_SAFETY_MARGIN_MS = 5 * 60 * 1000;

  constructor() {
    super("etsy");
    // Keyed per tenantId, same reasoning as EbayConnector — never shared
    // across different customers' access tokens.
    this._accessTokenCache = {};
  }

  async getConnectionStatus() {
    if (!this.hasRequiredEnv(EtsyConnector.ENV)) {
      return {
        status: CONNECTION_STATUS.CONFIG_REQUIRED,
        detail: "Ready for credentials: register an app at etsy.com/developers, then set ETSY_KEYSTRING / ETSY_SHARED_SECRET / ETSY_REDIRECT_URI. Per-tenant connection happens via Connect Etsy on the Channels page, not a single shared refresh token.",
      };
    }
    return { status: CONNECTION_STATUS.CONFIG_REQUIRED, detail: "App credentials present — connect a shop via Connect Etsy to test a real listing call." };
  }

  /** App-level ping — proves the app credentials are valid, independent of
   * any tenant's connection. Etsy's openapi-ping endpoint needs only the
   * api key, no OAuth token, so this can run before any tenant connects.
   *
   * x-api-key must be `<keystring>:<shared_secret>`. VERIFIED against the
   * live production API 2026-08-20: the keystring alone returns
   * 403 "Shared secret is required in x-api-key header."; the colon-joined
   * pair returns 200 with the real application_id. Do not drop the secret. */
  async testConnection() {
    const keystring = process.env.ETSY_KEYSTRING;
    const sharedSecret = process.env.ETSY_SHARED_SECRET;
    if (!keystring || !sharedSecret) {
      return {
        status: CONNECTION_STATUS.CONFIG_REQUIRED,
        detail: "Etsy ping needs both ETSY_KEYSTRING and ETSY_SHARED_SECRET (x-api-key is the colon-joined pair)",
      };
    }
    try {
      const res = await fetch(`${EtsyConnector.API_BASE}/openapi-ping`, {
        headers: { "x-api-key": `${keystring}:${sharedSecret}` },
        signal: AbortSignal.timeout(10_000),
      });
      return res.ok
        ? { status: CONNECTION_STATUS.CONNECTED, detail: "Etsy API ping succeeded (app-level key only — connect a shop separately to list)" }
        : { status: CONNECTION_STATUS.CONFIG_REQUIRED, detail: `Etsy ping failed (HTTP ${res.status})` };
    } catch (err) {
      return {
        status: CONNECTION_STATUS.CONFIG_REQUIRED,
        detail: err.name === "TimeoutError" ? "Etsy did not respond within 10s" : `Etsy request failed: ${err.message}`,
      };
    }
  }

  /** Live probe against THIS tenant's own connected shop, not just the
   * app-level key testConnection() checks. Fetches the shop record by the
   * shop_id stored at connect time — proves the specific stored access
   * token still works for the specific shop, not merely that the app's
   * ETSY_KEYSTRING is valid. Used by the Connected Accounts page. */
  async testTenantConnection(tenantId) {
    if (!tenantId) return { status: CONNECTION_STATUS.NOT_CONNECTED, detail: "No tenant to check." };
    let cached;
    try {
      cached = await this._getAccessToken(tenantId);
    } catch (err) {
      return { status: CONNECTION_STATUS.CONFIG_REQUIRED, detail: err.message };
    }
    try {
      const res = await fetch(`${EtsyConnector.API_BASE}/shops/${cached.shopId}`, {
        headers: {
          Authorization: `Bearer ${cached.token}`,
          "x-api-key": process.env.ETSY_KEYSTRING,
        },
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) {
        return { status: CONNECTION_STATUS.CONFIG_REQUIRED, detail: `Token stored, but Etsy rejected it (HTTP ${res.status}) — reconnect Etsy.` };
      }
      const shop = await res.json().catch(() => null);
      return {
        status: CONNECTION_STATUS.CONNECTED,
        detail: `Your Etsy shop is connected${shop?.shop_name ? ` ("${shop.shop_name}")` : ""}.`,
      };
    } catch (err) {
      return {
        status: CONNECTION_STATUS.CONFIG_REQUIRED,
        detail: err.name === "TimeoutError" ? "Etsy did not respond within 10s" : `Etsy request failed: ${err.message}`,
      };
    }
  }

  /** Fetches a tenant's decrypted Etsy refresh token + metadata (shop_id)
   * via the service_role-only RPCs (migrations 0013-0015). Returns null if
   * this tenant hasn't connected Etsy. Requires SUPABASE_SERVICE_ROLE_KEY. */
  async _getTenantConnection(tenantId) {
    if (!tenantId) return null;
    const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!serviceKey) {
      throw new EtsyListingError(
        "service_role_key_missing",
        "SUPABASE_SERVICE_ROLE_KEY is not configured — cannot look up a tenant's own Etsy connection.",
        { statusCode: 500 },
      );
    }
    const headers = {
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
      "Content-Type": "application/json",
    };
    const environment = "production";

    const [tokenRes, metaRes] = await Promise.all([
      fetch(`${process.env.SUPABASE_URL}/rest/v1/rpc/get_decrypted_marketplace_token`, {
        method: "POST", headers,
        body: JSON.stringify({ p_tenant_id: tenantId, p_marketplace: "etsy", p_environment: environment }),
      }),
      fetch(`${process.env.SUPABASE_URL}/rest/v1/rpc/get_marketplace_connection_metadata`, {
        method: "POST", headers,
        body: JSON.stringify({ p_tenant_id: tenantId, p_marketplace: "etsy", p_environment: environment }),
      }),
    ]);
    if (!tokenRes.ok) {
      throw new EtsyListingError(
        "tenant_token_lookup_failed", `Failed to look up tenant's Etsy connection (HTTP ${tokenRes.status})`,
        { statusCode: 502 },
      );
    }
    const refreshToken = await tokenRes.json();
    if (!refreshToken) return null; // RPC returns null when not connected

    const metadata = metaRes.ok ? await metaRes.json() : null;
    const shopId = metadata?.shopId || metadata?.shop_id || null;
    if (!shopId) {
      throw new EtsyListingError(
        "etsy_shop_id_missing",
        "This Etsy connection has no shop_id on record — reconnect via Connect Etsy.",
        { statusCode: 409 },
      );
    }
    return { refreshToken, shopId };
  }

  /** Cached OAuth access token for createListing(). Refreshing uses Etsy's
   * public-client PKCE token endpoint — client_id only, no client_secret in
   * the body, per Etsy's documented OAuth flow. [Likely, not yet exercised
   * against a live token — app registration was pending review as of
   * 2026-08-20. Re-verify the exact refresh request shape the first time
   * this actually runs.] */
  /** Tenant access token with health tracking (lib/channels/connectionHealth.js). */
  async _getAccessToken(tenantId) {
    return guardToken({ platform: "etsy", tenantId, load: () => this._loadAccessToken(tenantId) });
  }

  async _loadAccessToken(tenantId) {
    const now = Date.now();
    const cacheKey = tenantId || "__shared__";
    if (this._accessTokenCache?.[cacheKey] && now < this._accessTokenCache[cacheKey].expiresAt) {
      return this._accessTokenCache[cacheKey];
    }
    this._accessTokenCache = this._accessTokenCache || {};

    const conn = await this._getTenantConnection(tenantId);
    if (!conn) {
      throw new EtsyListingError("etsy_not_connected", "This account hasn't connected Etsy yet.", { statusCode: 409 });
    }

    let res;
    try {
      res = await fetch("https://api.etsy.com/v3/public/oauth/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "refresh_token",
          client_id: process.env.ETSY_KEYSTRING,
          refresh_token: conn.refreshToken,
        }),
        signal: AbortSignal.timeout(10_000),
      });
    } catch (err) {
      throw new EtsyListingError(
        "token_refresh_failed",
        err.name === "TimeoutError" ? "Etsy did not respond within 10s while refreshing the access token" : `Etsy token refresh failed: ${err.message}`,
        { statusCode: 502 },
      );
    }

    if (!res.ok) {
      throw new EtsyListingError("token_refresh_failed", `Etsy token refresh returned HTTP ${res.status}`, { statusCode: res.status });
    }
    const body = await res.json();
    if (!body.access_token) {
      throw new EtsyListingError("token_refresh_failed", "Etsy token refresh succeeded but returned no access_token", { statusCode: 502 });
    }

    const expiresInMs = (body.expires_in || 3600) * 1000;
    const cached = { token: body.access_token, shopId: conn.shopId, expiresAt: now + expiresInMs - EtsyConnector.TOKEN_EXPIRY_SAFETY_MARGIN_MS };
    this._accessTokenCache[cacheKey] = cached;
    return cached;
  }

  /**
   * Create (and optionally activate) an Etsy listing via the internal
   * Python bridge service (/etsy/create-listing). This class does not
   * reimplement Etsy's Listings API; it only fetches an access token +
   * shop_id and forwards the request.
   *
   * @param {object} product Matches EtsyProduct fields — see
   *   lib/etsy_listing.py: sku, title, description, price, who_made,
   *   when_made, is_supply, taxonomy_id, shipping_profile_id, images.
   * @param {object} [options]
   * @param {boolean} [options.dryRun=true] Creating a DRAFT is free even
   *   with dryRun:false — only target_state:"active" is the money/live
   *   boundary and needs the full gate (dryRun:false + confirm +
   *   service token + the bridge started with --allow-live etsy).
   * @param {"draft"|"active"} [options.targetState="draft"]
   * @param {string} [options.confirm] Must be exactly "PUBLISH_LIVE" to
   *   activate; ignored for drafts.
   * @param {string} [options.tenantId] Resolved server-side from the
   *   caller's own session — never accept directly from client input.
   * @returns {Promise<object>} The bridge service's response.
   * @throws {EtsyListingError}
   */
  /** Live create runs lookup-before-create with 3 tries and backoff (lib/channels/createGuard.js). Dry runs and unconfigured calls are unchanged. */
  async createListing(product, options = {}) {
    if ((options.dryRun ?? true) || !product?.sku) {
      return this._createListingNow(product, options);
    }
    const outcome = await guardedCreate({
      findExisting: () => this._findExistingListing(product, options),
      create: () => this._createListingNow(product, options),
      sleep: options.sleep,
    });
    return { ...outcome.value, reused: outcome.reused, attempts: outcome.attempts };
  }

  /** Etsy has no SKU filter, so drafts then active listings are scanned for the SKU. Any match is reused, never re-created. */
  async _findExistingListing(product, options) {
    const cached = await this._getAccessToken(options.tenantId);
    const headers = { Authorization: `Bearer ${cached.token}`, "x-api-key": process.env.ETSY_KEYSTRING };
    for (const state of ["draft", "active"]) {
      const hit = await scanPages({
        platform: "etsy",
        maxPages: 20,
        fetchPage: async (page) => {
          const url = `${EtsyConnector.API_BASE}/shops/${encodeURIComponent(cached.shopId)}/listings?state=${state}&limit=100&offset=${page * 100}`;
          let res;
          try {
            res = await fetch(url, { headers, signal: AbortSignal.timeout(15_000) });
          } catch (err) {
            throw new EtsyListingError("lookup_failed", `Etsy listing lookup failed: ${err.message}`, { statusCode: 502, step: "lookup" });
          }
          const body = await res.json().catch(() => null);
          if (!res.ok) {
            throw new EtsyListingError("lookup_failed", `Etsy listing lookup failed (HTTP ${res.status})`, { statusCode: res.status, step: "lookup", etsyBody: body });
          }
          const items = Array.isArray(body?.results) ? body.results : [];
          return { items, hasMore: items.length === 100 };
        },
        match: (listing) => (Array.isArray(listing.skus) && listing.skus.includes(product.sku) ? listing : null),
      });
      if (hit) {
        return { live: true, result: { ok: true, dry_run: false, published: state === "active", listingId: String(hit.listing_id), state, reused: true } };
      }
    }
    return null;
  }

  async _createListingNow(product, options = {}) {
    const { dryRun = true, targetState = "draft", confirm, tenantId } = options;

    // A preview never calls the listing bridge. The bridge is only for a real draft or publish.
    if (dryRun && targetState !== "active") {
      return {
        ok: true,
        dry_run: true,
        published: false,
        payload: {
          title: product?.title || "",
          description: product?.description || "",
          price: product?.price ?? null,
          quantity: product?.quantity ?? null,
          sku: product?.sku || null,
        },
        would_call: [`POST ${EtsyConnector.LISTING_SERVICE_URL}/etsy/create-listing`],
        note: "Dry run only. Nothing was sent to Etsy.",
      };
    }

    let accessToken = null;
    let shopId = null;
    if (!dryRun || targetState === "active") {
      const cached = await this._getAccessToken(tenantId);
      accessToken = cached.token;
      shopId = cached.shopId;
    }

    // api_key must be the colon-joined "<keystring>:<shared_secret>" pair —
    // EtsyListingClient.__init__ (lib/etsy_listing.py) rejects a bare
    // keystring outright with EtsyValidationError before any network call,
    // exactly matching what testConnection() above already found live: a
    // bare keystring gets 403 "Shared secret is required in x-api-key
    // header." A prior version of this line sent the bare keystring, which
    // would have failed every single Etsy listing call, including dry-run
    // drafts, on first use.
    const requestBody = {
      access_token: accessToken || "dry-run-placeholder",
      shop_id: shopId || "dry-run-placeholder",
      api_key: `${process.env.ETSY_KEYSTRING}:${process.env.ETSY_SHARED_SECRET}`,
      product,
      dry_run: dryRun,
      target_state: targetState,
    };
    if (confirm !== undefined) requestBody.confirm = confirm;

    const headers = { "Content-Type": "application/json" };
    if (dryRun === false && targetState === "active") {
      const serviceToken = process.env.ETSY_LISTING_SERVICE_TOKEN || process.env.EBAY_LISTING_SERVICE_TOKEN;
      if (serviceToken) headers["X-Listing-Service-Token"] = serviceToken;
    }

    let res;
    try {
      res = await fetch(`${EtsyConnector.LISTING_SERVICE_URL}/etsy/create-listing`, {
        method: "POST", headers, body: JSON.stringify(requestBody),
        signal: AbortSignal.timeout(30_000),
      });
    } catch (err) {
      throw new EtsyListingError(
        "bridge_unreachable",
        err.name === "TimeoutError" ? "Etsy listing service did not respond within 30s" : `Etsy listing service unreachable at ${EtsyConnector.LISTING_SERVICE_URL} — is it running? (${err.message})`,
        { statusCode: 503 },
      );
    }

    let body;
    try {
      body = await res.json();
    } catch {
      throw new EtsyListingError("bridge_bad_response", `Etsy listing service returned a non-JSON response (HTTP ${res.status})`, { statusCode: 502 });
    }

    if (!res.ok) {
      const detail = (body && typeof body.detail === "object") ? body.detail : body;
      throw new EtsyListingError(
        (detail && detail.code) || "listing_failed",
        (detail && detail.message) || `Etsy listing service returned HTTP ${res.status}`,
        { statusCode: res.status, step: detail && detail.step, listingId: detail && detail.listing_id, etsyStatus: detail && detail.etsy_status, etsyBody: detail && detail.etsy_body },
      );
    }

    return body;
  }

  // ------------------------------------------------- Group / variation listings
  // One Etsy listing whose buyer picks an option (Third Variation Tutorial):
  // POST a draft, upload photos as binary, PUT the inventory — products[] with
  // property_values and per-option price/quantity/sku — then PATCH active.
  // Custom variation property ids are 513/514/516 (≤3, first = 513); one
  // variation property allows at most 70 products. Prices on the way in are
  // decimal dollars in offerings and integer PENNIES on the draft form.
  // dryRun defaults to TRUE and makes no network calls (zero-network preview,
  // same as EbayConnector.createGroupListing).

  static ETSY_CUSTOM_PROPERTY_ID = 513; // first custom variation slot
  static ETSY_MAX_PRODUCTS = 70; // one variation property → ≤70 products
  static ETSY_TITLE_MAX = 140;
  static ETSY_OPTION_MAX = 50; // Etsy's limit on one variation value's text

  /** The PUT /listings/{id}/inventory body for a group. Pure — tests assert it directly. */
  static buildInventoryPayload(group, items, { propertyId = EtsyConnector.ETSY_CUSTOM_PROPERTY_ID, propertyName = "Option" } = {}) {
    if (group.mode === "lot") {
      return {
        products: [
          {
            sku: String(group.parent_sku || (items[0] && items[0].sku) || ""),
            property_values: [],
            offerings: [
              { price: Number(group.lot_price), quantity: Math.min(...items.map((i) => i.quantity)), is_enabled: true },
            ],
          },
        ],
        price_on_property: [],
        quantity_on_property: [],
        sku_on_property: [],
      };
    }
    return {
      products: items.map((it) => ({
        sku: it.sku,
        property_values: [{ property_id: propertyId, property_name: propertyName, values: [it.title] }],
        offerings: [{ price: Number(it.price), quantity: it.quantity, is_enabled: true }],
      })),
      price_on_property: [propertyId],
      quantity_on_property: [propertyId],
      sku_on_property: [propertyId],
    };
  }

  /** Deepest seller-taxonomy node whose name shares a word with the title.
   * Returns null when nothing matches — never a blind category guess. */
  static pickTaxonomyNode(nodes, title) {
    const stop = new Set(["the", "and", "for", "with", "and", "set", "of"]);
    const words = new Set(
      String(title || "")
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((w) => w.length >= 3 && !stop.has(w)),
    );
    let best = null;
    let bestScore = 0;
    for (const n of nodes || []) {
      const name = String((n && n.name) || "").toLowerCase();
      if (!name) continue;
      const nameWords = name.split(/[^a-z0-9]+/).filter(Boolean);
      let hits = 0;
      for (const w of nameWords) if (words.has(w)) hits += 1;
      if (!hits) continue;
      const score = hits * 10 + Number(n.level || 0);
      if (score > bestScore) {
        bestScore = score;
        best = n;
      }
    }
    return best;
  }

  _etsyHeaders(token) {
    return {
      "x-api-key": `${process.env.ETSY_KEYSTRING}:${process.env.ETSY_SHARED_SECRET}`,
      Authorization: `Bearer ${token}`,
    };
  }

  /** One Etsy call with both required auth headers. `form` sends
   * x-www-form-urlencoded, `multipart` a FormData body, `json` JSON. */
  async _etsyCall(token, method, p, { query, json, form, multipart, ok = [200, 201], step } = {}) {
    const url = new URL(`${EtsyConnector.API_BASE}${p}`);
    for (const [k, v] of Object.entries(query || {})) if (v != null && v !== "") url.searchParams.set(k, String(v));
    const headers = { ...this._etsyHeaders(token) };
    let body;
    if (form) {
      headers["content-type"] = "application/x-www-form-urlencoded";
      body = new URLSearchParams(form).toString();
    } else if (json !== undefined) {
      headers["content-type"] = "application/json";
      body = JSON.stringify(json);
    } else if (multipart) {
      body = multipart; // fetch sets the multipart boundary itself
    }
    let res;
    try {
      res = await fetch(url, { method, headers, body, signal: AbortSignal.timeout(30_000) });
    } catch (err) {
      throw new EtsyListingError(
        "etsy_unreachable",
        err.name === "TimeoutError" ? "Etsy did not respond within 30 seconds" : `Etsy request failed: ${err.message}`,
        { statusCode: 503, step },
      );
    }
    const parsed = await res.json().catch(() => null);
    if (!ok.includes(res.status)) {
      const detail =
        (parsed && (parsed.error || parsed.detail || parsed.message)) ||
        (parsed ? JSON.stringify(parsed).slice(0, 300) : `HTTP ${res.status}`);
      throw new EtsyListingError("etsy_rejected", `Etsy ${step || method} failed: ${typeof detail === "string" ? detail : JSON.stringify(detail).slice(0, 300)}`, {
        statusCode: 502,
        step,
        listingId: parsed && parsed.listing_id ? String(parsed.listing_id) : undefined,
        etsyStatus: res.status,
        etsyBody: parsed || undefined,
      });
    }
    return parsed;
  }

  /**
   * Post a group/variation listing to Etsy as ONE listing with buyer-selectable
   * options. dryRun (default true) = zero-network preview of every call.
   * Live requires confirm: "PUBLISH_LIVE".
   */
  async createGroupListing(group, options = {}) {
    const { dryRun = true, confirm, tenantId } = options;
    const check = validateOptionGroup(group, {
      site: "Etsy",
      maxOptions: EtsyConnector.ETSY_MAX_PRODUCTS,
      optionNameMax: EtsyConnector.ETSY_OPTION_MAX,
      titleMax: EtsyConnector.ETSY_TITLE_MAX,
    });
    if (!check.ok) throw new EtsyListingError("invalid_group", check.errors.join("; "), { statusCode: 400 });
    const items = check.items;
    const propertyId = EtsyConnector.ETSY_CUSTOM_PROPERTY_ID;
    const inventory = EtsyConnector.buildInventoryPayload({ ...group, mode: check.mode }, items, { propertyId });
    const images = groupImages(items, 10);
    const lotQuantity = Math.min(...items.map((i) => i.quantity));
    const draftForm = {
      quantity: String(check.mode === "lot" ? lotQuantity : items.reduce((s, i) => s + i.quantity, 0)),
      title: String(group.title).trim().slice(0, EtsyConnector.ETSY_TITLE_MAX),
      description: String(group.description || "").trim(),
      // integer pennies on the draft form, per the official Listings Tutorial
      price: String(
        Math.round(Number(check.mode === "lot" ? group.lot_price : Math.min(...items.map((i) => i.price))) * 100),
      ),
      who_made: String(group.who_made || "someone_else"),
      when_made: String(group.when_made || "2020_2023"),
      is_supply: "false",
      taxonomy_id: String(group.etsy_taxonomy_id || "<picked from GET /seller-taxonomy/nodes>"),
      shipping_profile_id: String(group.etsy_shipping_profile_id || "<the shop's first shipping profile>"),
      readiness_state_id: String(group.etsy_readiness_state_id || "<the shop's processing profile>"),
    };
    const payload = {
      createDraftListing: { method: "POST", path: "/v3/application/shops/{shop_id}/listings?legacy=false", form: draftForm },
      uploadImages: images,
      updateListingInventory: { method: "PUT", path: "/v3/application/listings/{listing_id}/inventory?legacy=false", json: inventory },
      activate: { method: "PATCH", path: "/v3/application/shops/{shop_id}/listings/{listing_id}", form: { state: "active" } },
    };

    if (dryRun) {
      return {
        ok: true,
        dry_run: true,
        published: false,
        payload,
        would_call: [
          "GET Etsy /seller-taxonomy/nodes — pick the category from the title (no default exists)",
          "GET Etsy /shops/{shop_id}/shipping-profiles — the shop's own shipping terms (no safe default)",
          "GET Etsy /shops/{shop_id}/readiness-state-definitions — processing profile; created once (ready to ship, 1–5 days) if missing",
          `POST Etsy /shops/{shop_id}/listings — a draft (${draftForm.quantity} unit(s) at ${draftForm.price} pennies)`,
          `POST Etsy /listings/{id}/images — ${images.length} photo(s), binary upload`,
          `PUT Etsy /listings/{id}/inventory — ${inventory.products.length} product(s) with custom property ${propertyId} ("Option")`,
          'PATCH Etsy /listings/{id} {state:"active"} — only when confirm is "PUBLISH_LIVE"',
        ],
        note: "Preview only — nothing was posted.",
      };
    }

    if (confirm !== "PUBLISH_LIVE") {
      return {
        ok: true,
        dry_run: false,
        published: false,
        note: 'Live call skipped — pass confirm: "PUBLISH_LIVE".',
        payload,
      };
    }
    if (!this.hasRequiredEnv(EtsyConnector.ENV)) {
      throw new EtsyListingError("etsy_missing_env", `Missing Etsy credentials (${EtsyConnector.ENV.filter((v) => !process.env[v]).join(", ")}).`, { statusCode: 409 });
    }

    const cached = await this._getAccessToken(tenantId);
    const { token, shopId } = cached;
    const steps = [];

    // 1. Category — chosen from the shop's own taxonomy, never guessed.
    const tax = await this._etsyCall(token, "GET", "/seller-taxonomy/nodes", { step: "taxonomy" });
    const node = EtsyConnector.pickTaxonomyNode(tax && tax.results, group.title);
    if (!node) {
      throw new EtsyListingError("etsy_no_taxonomy", `No Etsy category matched the title "${group.title}" — rename the listing and try again.`, { statusCode: 400, step: "taxonomy" });
    }
    steps.push(`category ${node.id} (${node.name})`);

    // 2. Shipping profile — the seller's own terms; refuse rather than invent.
    const ship = await this._etsyCall(token, "GET", `/shops/${shopId}/shipping-profiles`, { step: "shipping" });
    const shipping = (ship && ship.results && ship.results[0]) || null;
    if (!shipping) {
      throw new EtsyListingError(
        "etsy_no_shipping_profile",
        "This Etsy shop has no shipping profile. Create one in Etsy (Settings → Shipping profiles) first — BossListers will not invent shipping terms.",
        { statusCode: 409, step: "shipping" },
      );
    }
    steps.push(`shipping profile ${shipping.shipping_profile_id}`);

    // 3. Processing profile (readiness state) — required for physical listings
    // since Etsy's Processing Profiles migration; create the standard one once.
    let ready = await this._etsyCall(token, "GET", `/shops/${shopId}/readiness-state-definitions`, { step: "readiness" });
    let readiness = (ready && ready.results && ready.results[0]) || null;
    if (!readiness) {
      readiness = await this._etsyCall(
        token,
        "POST",
        `/shops/${shopId}/readiness-state-definitions`,
        { json: { readiness_state: "ready_to_ship", min_processing_time: 1, max_processing_time: 5 }, ok: [200, 201], step: "readiness_create" },
      );
      steps.push("created processing profile (ready to ship, 1–5 days)");
    }
    const readinessId = readiness && (readiness.readiness_state_definition_id || readiness.id);
    if (!readinessId) {
      throw new EtsyListingError("etsy_no_readiness", "Etsy returned no processing profile for this shop — set one up in Etsy (Settings → Processing profiles).", { statusCode: 409, step: "readiness" });
    }
    steps.push(`processing profile ${readinessId}`);

    // 4. The draft, with the real ids filled in.
    const draft = await this._etsyCall(token, "POST", `/shops/${shopId}/listings`, {
      query: { legacy: "false" },
      form: { ...draftForm, taxonomy_id: String(node.id), shipping_profile_id: String(shipping.shipping_profile_id), readiness_state_id: String(readinessId) },
      ok: [201],
      step: "create_draft",
    });
    const listingId = draft && draft.listing_id;
    if (!listingId) throw new EtsyListingError("etsy_no_listing_id", "Etsy created no listing id.", { statusCode: 502, step: "create_draft" });
    steps.push(`draft ${listingId}`);

    // 5. Photos — binary upload, one per unique option image (max 10).
    let uploaded = 0;
    for (const imgUrl of images) {
      let bytes;
      let contentType = "image/jpeg";
      try {
        const dl = await fetch(imgUrl, { signal: AbortSignal.timeout(30_000) });
        if (!dl.ok) continue;
        bytes = Buffer.from(await dl.arrayBuffer());
        contentType = dl.headers.get("content-type") || contentType;
      } catch {
        continue; // a missing photo leaves the draft valid; activation needs at least one
      }
      if (!bytes.length) continue;
      const fd = new FormData();
      fd.append("image", new Blob([bytes], { type: contentType }), "image.jpg");
      try {
        await this._etsyCall(token, "POST", `/shops/${shopId}/listings/${listingId}/images`, { multipart: fd, ok: [201], step: "upload_image" });
        uploaded += 1;
      } catch {
        // keep going — the bridge's rule: only a total upload failure blocks activation
      }
    }
    if (images.length && uploaded === 0) {
      throw new EtsyListingError("etsy_no_images", "No photo could be uploaded to Etsy — Etsy needs one photo to activate a listing.", { statusCode: 409, step: "upload_image", listingId: String(listingId) });
    }
    steps.push(`${uploaded} photo(s) uploaded`);

    // 6. Inventory — products[] with the custom variation property.
    await this._etsyCall(token, "PUT", `/listings/${listingId}/inventory`, {
      query: { legacy: "false" },
      json: inventory,
      step: "inventory",
    });
    steps.push(`${inventory.products.length} product(s) with property ${propertyId}`);

    // 7. Activate — the only step that puts it in front of buyers.
    const activated = await this._etsyCall(token, "PATCH", `/shops/${shopId}/listings/${listingId}`, {
      form: { state: "active" },
      step: "activate",
    });
    if (!activated || activated.state !== "active") {
      throw new EtsyListingError("etsy_not_active", "Etsy accepted the listing but it is not active.", {
        statusCode: 502,
        step: "activate",
        listingId: String(listingId),
      });
    }
    steps.push("active");

    return {
      ok: true,
      dry_run: false,
      published: true,
      listingId: String(listingId),
      url: `https://www.etsy.com/listing/${listingId}`,
      propertyId,
      products: inventory.products.length,
      imagesUploaded: uploaded,
      steps,
    };
  }

  // ------------------------------------------------- Sales + quantity sync
  /** The shop's paid receipts since an epoch-SECONDS checkpoint, paged. Each
   * receipt carries transactions[] with the buyer-facing sku — the join key
   * back to products.sku. Canceled receipts are filtered out by the caller. */
  async listReceipts(tenantId, { minLastModified = 0, limit = 100 } = {}) {
    const { token, shopId } = await this._getAccessToken(tenantId);
    const results = [];
    let offset = 0;
    for (let page = 0; page < 20; page++) {
      const body = await this._etsyCall(token, "GET", `/shops/${shopId}/receipts`, {
        query: { was_paid: "true", limit, offset, ...(minLastModified ? { min_last_modified: Math.floor(minLastModified) } : {}) },
        ok: [200],
        step: "receipts",
      });
      const rows = (body && body.results) || [];
      results.push(...rows);
      const count = Number((body && body.count) || 0);
      offset += rows.length;
      if (!rows.length || offset >= count) break;
    }
    return results;
  }

  /** Absolute quantities for one listing: read the inventory, change only the
   * offered quantities, PUT the whole set back — Etsy REPLACES on PUT, so
   * sending a single product would delete the others. Prices come from the
   * read inventory (never invented); a product Etsy did not report is held. */
  async setInventoryQuantities(tenantId, listingId, updates) {
    const { token } = await this._getAccessToken(tenantId);
    const inv = await this._etsyCall(token, "GET", `/listings/${listingId}/inventory`, { ok: [200], step: "read_inventory" });
    const products = (inv && inv.products) || [];
    const bySku = new Map(products.map((p) => [String(p.sku), p]));
    const pushed = [];
    const held = [];
    for (const u of updates) {
      const p = bySku.get(String(u.sku));
      if (!p || !Array.isArray(p.offerings) || !p.offerings.length) {
        held.push({ sku: u.sku, reason: "no such product on the Etsy listing" });
        continue;
      }
      const offering = p.offerings[0];
      const price = EtsyConnector.effectivePrice(offering.price);
      if (price == null || !(price > 0)) {
        held.push({ sku: u.sku, reason: "Etsy did not report a usable price for this product" });
        continue;
      }
      const quantity = Math.max(0, Number(u.quantity) || 0);
      p.offerings = [{ ...offering, price, quantity, is_enabled: offering.is_enabled !== false }];
      pushed.push({ sku: String(u.sku), quantity });
    }
    if (!pushed.length) return { ok: true, pushed: [], held };
    await this._etsyCall(token, "PUT", `/listings/${listingId}/inventory`, {
      query: { legacy: "false" },
      json: {
        products,
        price_on_property: (inv && inv.price_on_property) || [],
        quantity_on_property: (inv && inv.quantity_on_property) || [],
        sku_on_property: (inv && inv.sku_on_property) || [],
      },
      step: "write_inventory",
    });
    return { ok: true, pushed, held };
  }

  /** GET inventory reports price as a money object {amount, divisor} (or a
   * plain number/string); PUT takes decimal dollars. */
  static effectivePrice(price) {
    if (price == null) return null;
    if (typeof price === "number") return Number.isFinite(price) ? price : null;
    if (typeof price === "string") {
      const n = Number(price);
      return Number.isFinite(n) ? n : null;
    }
    if (typeof price === "object" && price.amount != null) {
      const divisor = Number(price.divisor) || 100;
      const n = Number(price.amount) / divisor;
      return Number.isFinite(n) ? n : null;
    }
    return null;
  }
}

/** Thrown by FacebookConnector.createListing() on any failure. Mirrors
 * EbayListingError/EtsyListingError's shape so callers can branch
 * consistently across all three connectors. */
class FacebookListingError extends Error {
  constructor(code, message, { statusCode, step, listingId, facebookStatus } = {}) {
    super(message);
    this.name = "FacebookListingError";
    this.code = code;
    this.statusCode = statusCode || 502;
    this.step = step;
    this.listingId = listingId;
    this.facebookStatus = facebookStatus;
  }
}

// ─────────────────────────────────────────────────────────────
// Facebook Marketplace — Graph API, Catalog/Product endpoints.
// Docs: https://developers.facebook.com/docs/marketing-api/catalog/
//
// Not per-tenant like eBay/Etsy: FB_ACCESS_TOKEN/FB_PAGE_ID are a single
// shared Page token, read directly from env, matching how
// lib/facebook_marketplace_listing.py's own _config() reads them.
// FB_APP_ID/FB_APP_SECRET (also in .env) are a DIFFERENT, weaker
// credential — they prove the Meta app itself is registered, but cannot
// create a listing on their own; a real Page access token is required.
//
// createListing() does NOT reimplement Facebook's Marketplace API here —
// that logic lives in lib/facebook_marketplace_listing.py (canonical
// client, 13 tests), called through the same internal Python bridge
// service used for eBay/Etsy (scripts/listing_service.py, localhost
// only, /facebook/create-listing).
// ─────────────────────────────────────────────────────────────
class FacebookConnector extends BaseConnector {
  static ENV = ["FB_ACCESS_TOKEN", "FB_PAGE_ID"];
  static GRAPH_BASE = "https://graph.facebook.com/v25.0";

  constructor() { super("facebook"); }

  async getConnectionStatus() {
    if (!this.hasRequiredEnv(FacebookConnector.ENV)) {
      const hasAppCreds = this.hasRequiredEnv(["FB_APP_ID", "FB_APP_SECRET"]);
      return {
        status: CONNECTION_STATUS.CONFIG_REQUIRED,
        detail: hasAppCreds
          ? "Meta app credentials present (FB_APP_ID/FB_APP_SECRET), but listing requires a Page access token: set FB_ACCESS_TOKEN and FB_PAGE_ID."
          : "Not configured — needs FB_ACCESS_TOKEN (Page access token with CATALOG_MANAGEMENT) and FB_PAGE_ID.",
      };
    }
    return { status: CONNECTION_STATUS.CONFIG_REQUIRED, detail: "Page token present — run Test Connection to verify (never assumed connected without a live test)." };
  }

  /** Live check: fetches the Page's own name via Graph API. Proves the
   * token is valid AND actually authorized for this specific page_id —
   * a token for a different page would fail here even though it's a
   * real, live Meta token. */
  async testConnection({ env = process.env, fetchImpl = fetch } = {}) {
    if (!env.FB_ACCESS_TOKEN) {
      return { status: CONNECTION_STATUS.NOT_CONNECTED, reasonCode: "not_connected", detail: "No Facebook Page key is saved." };
    }
    if (!env.FB_PAGE_ID) {
      return { status: CONNECTION_STATUS.CONFIG_REQUIRED, reasonCode: "incomplete_settings", detail: "Facebook key is saved, but FB_PAGE_ID is missing." };
    }
    try {
      const res = await fetchImpl(
        `${FacebookConnector.GRAPH_BASE}/${encodeURIComponent(env.FB_PAGE_ID)}?fields=id,name`,
        { headers: { Authorization: `Bearer ${env.FB_ACCESS_TOKEN}` }, signal: AbortSignal.timeout(10_000) },
      );
      const body = await res.json().catch(() => null);
      if (res.ok && body && !body.error) {
        return { status: CONNECTION_STATUS.CONNECTED, reasonCode: "working", detail: `Facebook Page key works${body.name ? ` for ${body.name}` : ""}.` };
      }
      const code = Number(body?.error?.code || 0);
      if (res.status === 401 || code === 190 || /expired|invalid.*token|token.*invalid/i.test(String(body?.error?.message || ""))) {
        return { status: CONNECTION_STATUS.CONFIG_REQUIRED, reasonCode: "expired", detail: "Facebook rejected the saved key as expired or invalid." };
      }
      if (res.status === 403 || [10, 200, 294].includes(code) || /permission|scope|not authorized/i.test(String(body?.error?.message || ""))) {
        return { status: CONNECTION_STATUS.CONFIG_REQUIRED, reasonCode: "missing_permission", detail: "Facebook key lacks permission to read this Page. Reconnect the Page and grant its required read permission." };
      }
      if (res.status === 429 || res.status >= 500) {
        return { status: CONNECTION_STATUS.CONFIG_REQUIRED, reasonCode: "network_problem", retryable: true, detail: "Facebook did not complete the check; key validity is unknown." };
      }
      return { status: CONNECTION_STATUS.CONFIG_REQUIRED, reasonCode: "cannot_check", detail: `Facebook returned an inconclusive response (HTTP ${res.status}).` };
    } catch (err) {
      return { status: CONNECTION_STATUS.CONFIG_REQUIRED, reasonCode: "network_problem", retryable: true, detail: err.name === "TimeoutError" ? "Facebook did not respond within 10s; key validity is unknown." : "Facebook could not be reached; key validity is unknown." };
    }
  }

  /**
   * Create a product in the Page's Commerce product catalog via direct
   * Graph API calls — no bridge service. Two-step: look up the Page's
   * default catalog (GET {page_id}/product_catalogs), then POST a product
   * into it. Requires a Page Access Token (not an app token) with
   * catalog_management — see testConnection()'s doc comment.
   *
   * @param {object} product title, description, price (number, USD),
   *   sku (used as retailer_id), images (string[]), condition
   *   ("new"|"refurbished"|"used", default "new"), category (optional).
   * @param {object} [options]
   * @param {boolean} [options.dryRun=true]
   * @param {string} [options.confirm] Must be exactly "PUBLISH_LIVE" to
   *   actually create the catalog product; with dryRun:false and no
   *   confirm, only the catalog lookup runs (proves the token/permissions
   *   work) and the product POST is skipped.
   * @returns {Promise<object>}
   * @throws {FacebookListingError}
   */
  /** Live create runs lookup-before-create with 3 tries and backoff (lib/channels/createGuard.js). Dry runs and unconfigured calls are unchanged. */
  async createListing(product, options = {}) {
    if ((options.dryRun ?? true) || !product?.title || !product?.sku || !this.hasRequiredEnv(FacebookConnector.ENV)) {
      return this._createListingNow(product, options);
    }
    await envGate("facebook");
    const outcome = await guardedCreate({
      findExisting: () => this._findExistingProduct(product),
      create: () => this._createListingNow(product, options),
      sleep: options.sleep,
    });
    return { ...outcome.value, reused: outcome.reused, attempts: outcome.attempts };
  }

  /** Catalog items are keyed by retailer_id (the SKU, sent in productBody). A match is live and is reused. */
  async _findExistingProduct(product) {
    const token = process.env.FB_ACCESS_TOKEN;
    const catalogId = await this._resolveCatalogId(token);
    let after = null;
    const hit = await scanPages({
      platform: "facebook",
      maxPages: 20,
      fetchPage: async () => {
        const url = `${FacebookConnector.GRAPH_BASE}/${catalogId}/products?fields=id,retailer_id&limit=100&access_token=${encodeURIComponent(token)}${after ? `&after=${encodeURIComponent(after)}` : ""}`;
        let res;
        try {
          res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
        } catch (err) {
          throw new FacebookListingError("request_failed", `Facebook product lookup failed: ${err.message}`, { statusCode: 502, step: "lookup" });
        }
        const body = await res.json().catch(() => null);
        if (!res.ok) {
          throw new FacebookListingError("lookup_failed", `Facebook product lookup failed (HTTP ${res.status})`, { statusCode: res.status, step: "lookup", facebookStatus: body });
        }
        after = body?.paging?.cursors?.after || null;
        return { items: Array.isArray(body?.data) ? body.data : [], hasMore: Boolean(body?.paging?.next) };
      },
      match: (item) => (item.retailer_id === product.sku ? item : null),
    });
    if (!hit) return null;
    return { live: true, result: { ok: true, dry_run: false, published: true, catalogId, listingId: hit.id, reused: true } };
  }

  /** The Page's catalog id. Throws when Graph fails or the Page has no catalog. */
  async _resolveCatalogId(token) {
    let catalogRes;
    try {
      catalogRes = await fetch(
        `${FacebookConnector.GRAPH_BASE}/${process.env.FB_PAGE_ID}/product_catalogs?access_token=${encodeURIComponent(token)}`,
        { signal: AbortSignal.timeout(15_000) },
      );
    } catch (err) {
      throw new FacebookListingError("request_failed", `Facebook catalog lookup failed: ${err.message}`, { statusCode: 502, step: "catalog_lookup" });
    }
    const catalogData = await catalogRes.json().catch(() => null);
    if (!catalogRes.ok) {
      throw new FacebookListingError(
        "catalog_lookup_failed",
        `Facebook catalog lookup failed (HTTP ${catalogRes.status}): ${catalogData?.error?.message || "unknown error"}`,
        { statusCode: catalogRes.status, step: "catalog_lookup", facebookStatus: catalogData },
      );
    }
    const catalogId = catalogData?.data?.[0]?.id;
    if (!catalogId) {
      throw new FacebookListingError(
        "no_catalog",
        "This Page has no product catalog set up — create one in Commerce Manager before listing products.",
        { statusCode: 409, step: "catalog_lookup" },
      );
    }
    return catalogId;
  }

  async _createListingNow(product, options = {}) {
    const { dryRun = true, confirm } = options;

    if (!product?.title || !product?.sku) {
      throw new FacebookListingError("missing_fields", "product.title and product.sku are required", { statusCode: 400 });
    }

    // Shared owner token: refuse a call the store will reject for an expired login.
    if (!dryRun) await envGate("facebook");

    const productBody = {
      retailer_id: product.sku,
      name: product.title,
      description: product.description || "",
      price: Math.round(Number(product.price || 0) * 100),
      currency: "USD",
      availability: "in stock",
      condition: product.condition || "new",
      image_url: product.images?.[0] || "",
      url: product.url || `https://facebook.com/${process.env.FB_PAGE_ID || "page"}`,
    };

    if (dryRun) {
      return {
        ok: true,
        dry_run: true,
        published: false,
        payload: productBody,
        would_call: [
          `GET ${FacebookConnector.GRAPH_BASE}/{FB_PAGE_ID}/product_catalogs`,
          `POST ${FacebookConnector.GRAPH_BASE}/{catalog_id}/products (only with confirm: "PUBLISH_LIVE")`,
        ],
      };
    }

    if (!this.hasRequiredEnv(FacebookConnector.ENV)) {
      throw new FacebookListingError("facebook_not_configured", "FB_ACCESS_TOKEN and FB_PAGE_ID must both be set.", { statusCode: 409 });
    }
    const token = process.env.FB_ACCESS_TOKEN;
    // A business-owned catalog is often not linked to the Page, so the Page
    // lookup returns nothing; FB_CATALOG_ID names the catalog directly.
    const catalogId = process.env.FB_CATALOG_ID || (await this._resolveCatalogId(token));

    if (confirm !== "PUBLISH_LIVE") {
      return { ok: true, dry_run: false, published: false, catalogId, note: "Catalog found and token verified, but product not created — pass confirm: \"PUBLISH_LIVE\" to create it." };
    }

    let productRes;
    try {
      productRes = await fetch(`${FacebookConnector.GRAPH_BASE}/${catalogId}/products`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...productBody, access_token: token }),
        signal: AbortSignal.timeout(15_000),
      });
    } catch (err) {
      throw new FacebookListingError("request_failed", `Facebook product creation failed: ${err.message}`, { statusCode: 502, step: "create_product" });
    }
    const productData = await productRes.json().catch(() => null);
    if (!productRes.ok || !productData?.id) {
      throw new FacebookListingError(
        "product_creation_failed",
        `Facebook product creation failed (HTTP ${productRes.status}): ${productData?.error?.message || "unknown error"}`,
        { statusCode: productRes.status, step: "create_product", facebookStatus: productData },
      );
    }

    return { ok: true, dry_run: false, published: true, catalogId, listingId: productData.id };
  }

  static async lookupPageCatalogId(token) {
    let catalogRes;
    try {
      catalogRes = await fetch(
        `${FacebookConnector.GRAPH_BASE}/${process.env.FB_PAGE_ID}/product_catalogs?access_token=${encodeURIComponent(token)}`,
        { signal: AbortSignal.timeout(15_000) },
      );
    } catch (err) {
      throw new FacebookListingError("request_failed", `Facebook catalog lookup failed: ${err.message}`, { statusCode: 502, step: "catalog_lookup" });
    }
    const catalogData = await catalogRes.json().catch(() => null);
    if (!catalogRes.ok) {
      throw new FacebookListingError(
        "catalog_lookup_failed",
        `Facebook catalog lookup failed (HTTP ${catalogRes.status}): ${catalogData?.error?.message || "unknown error"}`,
        { statusCode: catalogRes.status, step: "catalog_lookup", facebookStatus: catalogData },
      );
    }
    const catalogId = catalogData?.data?.[0]?.id;
    if (!catalogId) {
      throw new FacebookListingError(
        "no_catalog",
        "This Page has no product catalog set up — create one in Commerce Manager before listing products.",
        { statusCode: 409, step: "catalog_lookup" },
      );
    }
    return catalogId;
  }
}

class InstagramListingError extends Error {
  constructor(code, message, { statusCode, step, instagramStatus } = {}) {
    super(message);
    this.name = "InstagramListingError";
    this.code = code;
    this.statusCode = statusCode || 502;
    this.step = step;
    this.instagramStatus = instagramStatus;
  }
}

class InstagramConnector extends BaseConnector {
  static ENV = ["IG_ACCESS_TOKEN", "IG_APP_ID"];
  static GRAPH_BASE = "https://graph.instagram.com/v25.0";

  constructor() { super("instagram"); }

  // Render stores the token as INSTAGRAM_ACCESS_TOKEN; local .env uses IG_ACCESS_TOKEN.
  static accessToken(env = process.env) {
    return env.IG_ACCESS_TOKEN || env.INSTAGRAM_ACCESS_TOKEN || "";
  }

  // App ID: IG_APP_ID locally; on Render the Instagram client ID is the same app ID.
  static appId() {
    return process.env.IG_APP_ID || process.env.INSTAGRAM_CLIENT_ID || "";
  }

  hasInstagramEnv() {
    return Boolean(InstagramConnector.accessToken()) && Boolean(InstagramConnector.appId());
  }

  async getConnectionStatus() {
    if (!InstagramConnector.accessToken()) {
      return {
        status: CONNECTION_STATUS.NOT_CONNECTED,
        detail: "Not connected. Storefronts uses IG_ACCESS_TOKEN or INSTAGRAM_ACCESS_TOKEN, and neither is set.",
      };
    }
    return {
      status: CONNECTION_STATUS.CONFIG_REQUIRED,
      detail: "Instagram token is set. A live check is required before this shows as connected.",
    };
  }

  // Same credential Storefronts uses (token only). IG_APP_ID is required to
  // publish a photo, not to report that the account is connected.
  async testConnection({ env = process.env, fetchImpl = fetch } = {}) {
    const token = InstagramConnector.accessToken(env);
    if (!token) {
      return { status: CONNECTION_STATUS.NOT_CONNECTED, reasonCode: "not_connected", detail: "No Instagram access key is saved." };
    }
    try {
      // One small official read is enough to prove this same profile key works.
      const res = await fetchImpl(`${InstagramConnector.GRAPH_BASE}/me?fields=username,id`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(8_000),
      });
      const body = await res.json().catch(() => null);
      if (res.ok && body && !body.error && body.id) {
        return { status: CONNECTION_STATUS.CONNECTED, reasonCode: "working", detail: `Instagram key works${body.username ? ` for @${body.username}` : ""}.` };
      }
      const code = Number(body?.error?.code || 0);
      if (res.status === 401 || code === 190 || /expired|invalid.*token|token.*invalid/i.test(String(body?.error?.message || ""))) {
        return { status: CONNECTION_STATUS.CONFIG_REQUIRED, reasonCode: "expired", detail: "Instagram rejected the saved key as expired or invalid." };
      }
      if (res.status === 403 || [10, 200].includes(code) || /permission|scope|not authorized/i.test(String(body?.error?.message || ""))) {
        return { status: CONNECTION_STATUS.CONFIG_REQUIRED, reasonCode: "missing_permission", detail: "Instagram key lacks the permission for this profile read. Reconnect and approve instagram_business_basic." };
      }
      if (res.status === 429 || res.status >= 500) {
        return { status: CONNECTION_STATUS.CONFIG_REQUIRED, reasonCode: "network_problem", retryable: true, detail: "Instagram did not complete the check; key validity is unknown." };
      }
      return { status: CONNECTION_STATUS.CONFIG_REQUIRED, reasonCode: "cannot_check", detail: `Instagram returned an inconclusive response (HTTP ${res.status}).` };
    } catch (err) {
      return { status: CONNECTION_STATUS.CONFIG_REQUIRED, reasonCode: "network_problem", retryable: true, detail: err.name === "TimeoutError" ? "Instagram did not respond within 8s; key validity is unknown." : "Instagram could not be reached; key validity is unknown." };
    }
  }

  /**
   * Posts the product as an Instagram photo post (Content Publishing API,
   * direct calls — no bridge) with a caption built from title/price/
   * description. Two-step: create a media container, then publish it.
   *
   * This is NOT Instagram Shopping's product-catalog feature — that reuses
   * the same Facebook Commerce Catalog as FacebookConnector and needs a
   * Page+catalog link, out of scope here. This posts a real, real photo
   * with the listing details in the caption, same category of "real
   * direct API call" as every other connector in this file.
   *
   * @param {object} product title, description, price, images (string[],
   *   required — IG posts need at least one image URL), sku (optional,
   *   included in caption for reference).
   * @param {object} [options]
   * @param {boolean} [options.dryRun=true]
   * @param {string} [options.confirm] Must be "PUBLISH_LIVE" to actually
   *   publish; with dryRun:false and no confirm, only the media container
   *   is created (proves the token works) and publish is skipped.
   * @returns {Promise<object>}
   * @throws {InstagramListingError}
   */
  /** Live create runs lookup-before-create with 3 tries and backoff (lib/channels/createGuard.js). Dry runs and unconfigured calls are unchanged. */
  async createListing(product, options = {}) {
    if ((options.dryRun ?? true) || !product?.title || !product?.images?.length || !this.hasRequiredEnv(InstagramConnector.ENV)) {
      return this._createListingNow(product, options);
    }
    await envGate("instagram");
    const outcome = await guardedCreate({
      findExisting: () => this._findExistingPost(product),
      create: () => this._createListingNow(product, options),
      sleep: options.sleep,
    });
    return { ...outcome.value, reused: outcome.reused, attempts: outcome.attempts };
  }

  /** Caption used for the post. Instagram exposes no SKU field, so the caption (which carries "SKU: ...") is the match key. */
  _caption(product) {
    const priceLine = product.price != null ? `$${Number(product.price).toFixed(2)}` : "";
    return [product.title, priceLine, product.description, product.sku ? `SKU: ${product.sku}` : ""]
      .filter(Boolean).join("\n\n");
  }

  /** Recent media whose caption carries this SKU. A match is reused, never posted again. The "SKU:" line is matched, not the whole caption, because Instagram can normalize the rest. */
  async _findExistingPost(product) {
    const token = process.env.IG_ACCESS_TOKEN;
    const marker = `SKU: ${product.sku}`;
    let after = null;
    const hit = await scanPages({
      platform: "instagram",
      maxPages: 20,
      fetchPage: async () => {
        const url = `${InstagramConnector.GRAPH_BASE}/me/media?fields=id,caption&limit=50&access_token=${encodeURIComponent(token)}${after ? `&after=${encodeURIComponent(after)}` : ""}`;
        let res;
        try {
          res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
        } catch (err) {
          throw new InstagramListingError("request_failed", `Instagram post lookup failed: ${err.message}`, { statusCode: 502, step: "lookup" });
        }
        const body = await res.json().catch(() => null);
        if (!res.ok) {
          throw new InstagramListingError("lookup_failed", `Instagram post lookup failed (HTTP ${res.status})`, { statusCode: res.status, step: "lookup", instagramStatus: body });
        }
        after = body?.paging?.cursors?.after || null;
        return { items: Array.isArray(body?.data) ? body.data : [], hasMore: Boolean(body?.paging?.next) };
      },
      match: (media) => (typeof media.caption === "string" && media.caption.split(/\r?\n/).some((line) => line.trim() === marker) ? media : null),
    });
    if (!hit) return null;
    return { live: true, result: { ok: true, dry_run: false, published: true, listingId: hit.id, url: `https://www.instagram.com/p/${hit.id}/`, reused: true } };
  }

  async _createListingNow(product, options = {}) {
    const { dryRun = true, confirm } = options;

    if (!product?.title || !product?.images?.length) {
      throw new InstagramListingError("missing_fields", "product.title and at least one product.images URL are required", { statusCode: 400 });
    }

    // Shared owner token: refuse a call the store will reject for an expired login.
    if (!dryRun) await envGate("instagram");

    const caption = this._caption(product);

    if (dryRun) {
      return {
        ok: true,
        dry_run: true,
        published: false,
        payload: { image_url: product.images[0], caption },
        would_call: [
          `POST ${InstagramConnector.GRAPH_BASE}/me/media`,
          `POST ${InstagramConnector.GRAPH_BASE}/me/media_publish (only with confirm: "PUBLISH_LIVE")`,
        ],
      };
    }

    if (!this.hasInstagramEnv()) {
      throw new InstagramListingError("instagram_not_configured", "An Instagram access token and IG_APP_ID must both be set.", { statusCode: 409 });
    }
    const token = InstagramConnector.accessToken();

    let containerRes;
    try {
      containerRes = await fetch(`${InstagramConnector.GRAPH_BASE}/me/media`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ image_url: product.images[0], caption, access_token: token }),
        signal: AbortSignal.timeout(20_000),
      });
    } catch (err) {
      throw new InstagramListingError("request_failed", `Instagram media container request failed: ${err.message}`, { statusCode: 502, step: "create_container" });
    }
    const containerData = await containerRes.json().catch(() => null);
    if (!containerRes.ok || !containerData?.id) {
      throw new InstagramListingError(
        "container_creation_failed",
        `Instagram media container failed (HTTP ${containerRes.status}): ${containerData?.error?.message || "unknown error"}`,
        { statusCode: containerRes.status, step: "create_container", instagramStatus: containerData },
      );
    }
    const containerId = containerData.id;

    if (confirm !== "PUBLISH_LIVE") {
      return { ok: true, dry_run: false, published: false, containerId, note: "Media container created but not published — pass confirm: \"PUBLISH_LIVE\" to post it." };
    }

    let publishRes;
    try {
      publishRes = await fetch(`${InstagramConnector.GRAPH_BASE}/me/media_publish`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ creation_id: containerId, access_token: token }),
        signal: AbortSignal.timeout(20_000),
      });
    } catch (err) {
      throw new InstagramListingError("request_failed", `Instagram publish request failed: ${err.message}`, { statusCode: 502, step: "publish", containerId });
    }
    const publishData = await publishRes.json().catch(() => null);
    if (!publishRes.ok || !publishData?.id) {
      throw new InstagramListingError(
        "publish_failed",
        `Instagram publish failed (HTTP ${publishRes.status}): ${publishData?.error?.message || "unknown error"}`,
        { statusCode: publishRes.status, step: "publish", containerId, instagramStatus: publishData },
      );
    }

    return { ok: true, dry_run: false, published: true, containerId, listingId: publishData.id, url: `https://www.instagram.com/p/${publishData.id}/` };
  }
}



// ─────────────────────────────────────────────────────────────
// Shopify — GraphQL Admin API, per-store access token.
// Docs: https://shopify.dev/docs/api/admin-graphql
// ─────────────────────────────────────────────────────────────
// ─────────────────────────────────────────────────────────────
// WooCommerce — REST API v3, consumer key/secret over HTTPS.
// Docs: https://woocommerce.github.io/woocommerce-rest-api-docs/
// ─────────────────────────────────────────────────────────────
class WooCommerceConnector extends BaseConnector {
  constructor() { super("woocommerce"); }

  static ENV = ["WOOCOMMERCE_STORE_URL", "WOOCOMMERCE_CONSUMER_KEY", "WOOCOMMERCE_CONSUMER_SECRET"];

  async getConnectionStatus() {
    if (!this.hasRequiredEnv(WooCommerceConnector.ENV)) {
      return {
        status: CONNECTION_STATUS.NOT_CONNECTED,
        detail: "Optional — not configured. Needs a WooCommerce site (WOOCOMMERCE_STORE_URL, WOOCOMMERCE_CONSUMER_KEY, WOOCOMMERCE_CONSUMER_SECRET).",
      };
    }
    return this.testConnection();
  }

  static normalizeUrl(raw) {
    const url = new URL(raw);
    if (url.protocol !== "https:") {
      throw new Error(
        "WOOCOMMERCE_STORE_URL must use https:// — Basic Auth over HTTP would leak the consumer secret."
      );
    }
    return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
  }

  async testConnection() {
    const base = WooCommerceConnector.normalizeUrl(process.env.WOOCOMMERCE_STORE_URL);
    const endpoint = `${base}/wp-json/wc/v3/system_status`;
    const key = process.env.WOOCOMMERCE_CONSUMER_KEY;
    const secret = process.env.WOOCOMMERCE_CONSUMER_SECRET;
    const auth = Buffer.from(`${key}:${secret}`).toString("base64");

    const attempt = (url, headers) =>
      fetch(url, { headers, signal: AbortSignal.timeout(10_000) });

    let res;
    try {
      res = await attempt(endpoint, { Authorization: `Basic ${auth}` });

      if (res.status === 401) {
        const fallback = new URL(endpoint);
        fallback.searchParams.set("consumer_key", key);
        fallback.searchParams.set("consumer_secret", secret);
        res = await attempt(fallback.toString(), {});
      }
    } catch (err) {
      return {
        status: CONNECTION_STATUS.CONFIG_REQUIRED,
        detail: err.name === "TimeoutError"
          ? "WooCommerce store did not respond within 10s"
          : `WooCommerce request failed: ${err.message}`,
      };
    }

    return res.ok
      ? { status: CONNECTION_STATUS.CONNECTED, detail: "WooCommerce REST API reachable" }
      : { status: CONNECTION_STATUS.CONFIG_REQUIRED, detail: `WooCommerce auth failed (HTTP ${res.status})` };
  }

  /** Static-key auth check for scripts/check-connections.js — thin wrapper
   * around getConnectionStatus() so the env-presence check and the
   * read-only live test (GET system_status, no writes) aren't duplicated. */
  async authenticate() {
    const result = await this.getConnectionStatus();
    return { connected: result.status === CONNECTION_STATUS.CONNECTED, detail: result.detail };
  }

  /**
   * Create a product listing via WooCommerce's REST API v3. Unlike
   * eBay/Etsy, WooCommerce has no separate "offer" or "draft object" step —
   * one POST creates the product with a `status` field. The safety model
   * mirrors eBay/Etsy anyway for consistency: `dryRun` (default true)
   * returns the payload without any network call; going live additionally
   * requires `options.publish: true` AND `options.confirm === "PUBLISH_LIVE"`
   * — so a caller can create real DRAFT products (visible only in the
   * store's admin, not on the storefront) with just `dryRun: false`, the
   * same middle ground Etsy's target_state:"draft" already has.
   *
   * @param {object} product { title, description, shortDescription, price,
   *   sku, images: string[], quantity, condition }
   * @param {object} [options]
   * @param {boolean} [options.dryRun=true]
   * @param {boolean} [options.publish=false] Only meaningful when dryRun is
   *   false. false => creates a real draft product. true => goes live on
   *   the storefront and additionally requires options.confirm.
   * @param {string} [options.confirm] Must be exactly "PUBLISH_LIVE" to
   *   publish; ignored otherwise.
   * @returns {Promise<object>}
   * @throws {WooCommerceListingError}
   */
  async createListing(product, options = {}) {
    const { dryRun = true, publish = false, confirm } = options;

    if (!product || !product.title) {
      throw new WooCommerceListingError(
        "invalid_product", "product.title is required.", { statusCode: 400 },
      );
    }
    if (publish && confirm !== "PUBLISH_LIVE") {
      throw new WooCommerceListingError(
        "confirm_required",
        "Publishing live requires options.publish=true AND options.confirm==='PUBLISH_LIVE'.",
        { statusCode: 400 },
      );
    }

    const payload = {
      name: product.title,
      type: "simple",
      status: publish ? "publish" : "draft",
      regular_price: typeof product.price === "number" ? product.price.toFixed(2) : String(product.price || ""),
      description: product.description || "",
      short_description: product.shortDescription || product.condition || "",
      images: (product.images || []).filter(Boolean).map((src) => ({ src })),
      manage_stock: true,
      stock_quantity: Number.isFinite(product.quantity) ? product.quantity : 1,
    };
    if (product.sku) payload.sku = String(product.sku);

    if (dryRun) {
      return { ok: true, dry_run: true, published: false, payload };
    }

    if (!this.hasRequiredEnv(WooCommerceConnector.ENV)) {
      throw new WooCommerceListingError(
        "not_configured",
        "WOOCOMMERCE_STORE_URL / WOOCOMMERCE_CONSUMER_KEY / WOOCOMMERCE_CONSUMER_SECRET are not set.",
        { statusCode: 409 },
      );
    }

    const base = WooCommerceConnector.normalizeUrl(process.env.WOOCOMMERCE_STORE_URL);
    const auth = Buffer.from(
      `${process.env.WOOCOMMERCE_CONSUMER_KEY}:${process.env.WOOCOMMERCE_CONSUMER_SECRET}`,
    ).toString("base64");

    let res;
    try {
      res = await fetch(`${base}/wp-json/wc/v3/products`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Basic ${auth}` },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(15_000),
      });
    } catch (err) {
      throw new WooCommerceListingError(
        "request_failed",
        err.name === "TimeoutError" ? "WooCommerce did not respond within 15s" : `WooCommerce request failed: ${err.message}`,
        { statusCode: 502 },
      );
    }

    let body;
    try {
      body = await res.json();
    } catch {
      throw new WooCommerceListingError(
        "bad_response", `WooCommerce returned a non-JSON response (HTTP ${res.status})`, { statusCode: 502 },
      );
    }

    if (!res.ok) {
      throw new WooCommerceListingError(
        body?.code || "listing_failed",
        body?.message || `WooCommerce returned HTTP ${res.status}`,
        { statusCode: res.status, wooBody: body },
      );
    }

    return {
      ok: true,
      dry_run: false,
      published: payload.status === "publish",
      productId: body.id,
      permalink: body.permalink,
      payload,
    };
  }
}

/** Thrown by WooCommerceConnector.createListing() on any failure. Mirrors
 * EbayListingError/EtsyListingError's shape for consistent caller handling. */
class WooCommerceListingError extends Error {
  constructor(code, message, { statusCode, wooBody } = {}) {
    super(message);
    this.name = "WooCommerceListingError";
    this.code = code;
    this.statusCode = statusCode || 502;
    this.wooBody = wooBody;
  }
}

/** Thrown by AmazonConnector.createListing() on any failure. Mirrors
 * EbayListingError/EtsyListingError's shape for consistent caller handling. */
class AmazonListingError extends Error {
  constructor(code, message, { statusCode } = {}) {
    super(message);
    this.name = "AmazonListingError";
    this.code = code;
    this.statusCode = statusCode || 502;
  }
}

/**
 * Amazon Selling Partner API (SP-API) — per-tenant OAuth via Login with
 * Amazon (LWA), same shared-app-registration / per-tenant-consent shape as
 * EbayConnector/EtsyConnector: one AMAZON_CLIENT_ID/SECRET app registration,
 * each tenant authorizes their own Seller Central account separately and
 * their refresh token is stored via store_marketplace_connection.
 *
 * createListing() is NOT implemented here — unlike eBay/Etsy's simple
 * REST+bearer-token calls, SP-API's Listings Items API requires AWS SigV4
 * request signing against a region-specific endpoint (na/eu/fe), which is a
 * separate, substantial piece of work. This class only covers connecting
 * the account; wiring up an actual listing bridge is future work.
 */
class AmazonConnector extends BaseConnector {
  static ENV = ["AMAZON_CLIENT_ID", "AMAZON_CLIENT_SECRET"];
  static TOKEN_EXPIRY_SAFETY_MARGIN_MS = 5 * 60 * 1000;

  constructor() {
    super("amazon");
    this._accessTokenCache = {};
  }

  async getConnectionStatus() {
    if (!this.hasRequiredEnv(AmazonConnector.ENV)) {
      return {
        status: CONNECTION_STATUS.CONFIG_REQUIRED,
        detail: "Ready for credentials: register an app at developer.amazonservices.com, then set AMAZON_CLIENT_ID / AMAZON_CLIENT_SECRET. Per-tenant connection happens via Connect Amazon on the Channels page.",
      };
    }
    return { status: CONNECTION_STATUS.CONFIG_REQUIRED, detail: "App credentials present — connect a Seller Central account via Connect Amazon to test a real call." };
  }

  /** No app-level ping exists for SP-API (every call needs a seller's own
   * authorized token) — unlike Etsy's openapi-ping, there's nothing to test
   * before a tenant connects. */
  async testConnection() {
    if (!this.hasRequiredEnv(AmazonConnector.ENV)) {
      return { status: CONNECTION_STATUS.CONFIG_REQUIRED, detail: "AMAZON_CLIENT_ID and AMAZON_CLIENT_SECRET are both required." };
    }
    return { status: CONNECTION_STATUS.CONFIG_REQUIRED, detail: "App credentials present. SP-API has no app-level ping — connect a Seller Central account to verify a real connection." };
  }

  /** The only live check that can ever prove Amazon "connected" — SP-API
   * has no app-level ping (see testConnection() above), so this tenant
   * probe IS the real status check the Connected Accounts page needs.
   * marketplaceParticipations is read-only and lists which marketplaces
   * this seller account participates in — a lightweight, side-effect-free
   * way to prove the stored access token is live. */
  async testTenantConnection(tenantId) {
    if (!tenantId) return { status: CONNECTION_STATUS.NOT_CONNECTED, detail: "No tenant to check." };
    let cached;
    try {
      cached = await this._getAccessToken(tenantId);
    } catch (err) {
      return { status: CONNECTION_STATUS.CONFIG_REQUIRED, detail: err.message };
    }
    try {
      const res = await fetch("https://sellingpartnerapi-na.amazon.com/sellers/v1/marketplaceParticipations", {
        headers: { "x-amz-access-token": cached.token, Accept: "application/json" },
        signal: AbortSignal.timeout(10_000),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        const e = body?.errors?.[0];
        return {
          status: CONNECTION_STATUS.CONFIG_REQUIRED,
          detail: `Token stored, but SP-API returned HTTP ${res.status}${e ? ` (${e.code}: ${e.message})` : ""} — reconnect Amazon.`,
        };
      }
      const count = body?.payload?.length ?? 0;
      return {
        status: CONNECTION_STATUS.CONNECTED,
        detail: `Your Amazon Seller Central account is connected (${count} marketplace ${count === 1 ? "participation" : "participations"}).`,
      };
    } catch (err) {
      return {
        status: CONNECTION_STATUS.CONFIG_REQUIRED,
        detail: err.name === "TimeoutError" ? "Amazon SP-API did not respond within 10s" : `Amazon SP-API request failed: ${err.message}`,
      };
    }
  }

  /** Fetches a tenant's decrypted Amazon refresh token via the same
   * generic service_role-only RPCs EtsyConnector uses, keyed by
   * p_marketplace: "amazon". */
  async _getTenantConnection(tenantId) {
    if (!tenantId) return null;
    const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!serviceKey) {
      throw new AmazonListingError(
        "service_role_key_missing",
        "SUPABASE_SERVICE_ROLE_KEY is not configured — cannot look up a tenant's own Amazon connection.",
        { statusCode: 500 },
      );
    }
    const headers = {
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
      "Content-Type": "application/json",
    };
    const tokenRes = await fetch(`${process.env.SUPABASE_URL}/rest/v1/rpc/get_decrypted_marketplace_token`, {
      method: "POST", headers,
      body: JSON.stringify({ p_tenant_id: tenantId, p_marketplace: "amazon", p_environment: "production" }),
    });
    if (!tokenRes.ok) {
      throw new AmazonListingError(
        "tenant_token_lookup_failed", `Failed to look up tenant's Amazon connection (HTTP ${tokenRes.status})`,
        { statusCode: 502 },
      );
    }
    const refreshToken = await tokenRes.json();
    return refreshToken ? { refreshToken } : null;
  }

  /** Cached LWA access token, refreshed via Amazon's standard OAuth token
   * endpoint (grant_type=refresh_token) — the same endpoint used for the
   * initial code exchange in pages/api/channels/amazon/callback.js. */
  /** Tenant access token with health tracking (lib/channels/connectionHealth.js). */
  async _getAccessToken(tenantId) {
    return guardToken({ platform: "amazon", tenantId, load: () => this._loadAccessToken(tenantId) });
  }

  async _loadAccessToken(tenantId) {
    const now = Date.now();
    const cacheKey = tenantId || "__shared__";
    if (this._accessTokenCache?.[cacheKey] && now < this._accessTokenCache[cacheKey].expiresAt) {
      return this._accessTokenCache[cacheKey];
    }

    const conn = await this._getTenantConnection(tenantId);
    if (!conn) {
      throw new AmazonListingError("amazon_not_connected", "This account hasn't connected Amazon yet.", { statusCode: 409 });
    }

    let res;
    try {
      res = await fetch("https://api.amazon.com/auth/o2/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "refresh_token",
          refresh_token: conn.refreshToken,
          client_id: process.env.AMAZON_CLIENT_ID,
          client_secret: process.env.AMAZON_CLIENT_SECRET,
        }),
        signal: AbortSignal.timeout(10_000),
      });
    } catch (err) {
      throw new AmazonListingError(
        "token_refresh_failed",
        err.name === "TimeoutError" ? "Amazon did not respond within 10s while refreshing the access token" : `Amazon token refresh failed: ${err.message}`,
        { statusCode: 502 },
      );
    }
    if (!res.ok) {
      throw new AmazonListingError("token_refresh_failed", `Amazon token refresh returned HTTP ${res.status}`, { statusCode: res.status });
    }
    const body = await res.json();
    if (!body.access_token) {
      throw new AmazonListingError("token_refresh_failed", "Amazon token refresh succeeded but returned no access_token", { statusCode: 502 });
    }

    const expiresInMs = (body.expires_in || 3600) * 1000;
    const cached = { token: body.access_token, expiresAt: now + expiresInMs - AmazonConnector.TOKEN_EXPIRY_SAFETY_MARGIN_MS };
    this._accessTokenCache[cacheKey] = cached;
    return cached;
  }

  /** @param {string} inventory.sellerId Required — the Amazon Merchant/Seller
   *   ID, used as a path segment (not looked up automatically; get it from
   *   Seller Central > Account Info, or the Get Marketplace Participations call).
   * @param {string} inventory.marketplaceId Required — e.g. "ATVPDKIKX0DER"
   *   for the US marketplace. Determines both the query param and which
   *   region's SP-API endpoint to call.
   * @param {string} [inventory.productType="PRODUCT"] An Amazon product-type
   *   name from the Product Type Definitions API. "PRODUCT" is a generic
   *   fallback that works for basic listings but real categories (shoes,
   *   electronics, etc.) have their own required attributes beyond what
   *   this method sets — look those up via Product Type Definitions first
   *   for anything beyond a minimal generic listing.
   * @param {boolean} [options.dryRun=true] Matches every other connector —
   *   creating a real Amazon listing requires dryRun:false explicitly.
   *
   * As of October 2, 2023, SP-API no longer requires AWS IAM / Signature
   * Version 4 — a plain LWA bearer token in x-amz-access-token is sufficient
   * for all operations including Listings Items
   * (https://developer-docs.amazon.com/sp-api/changelog/sp-api-will-no-longer-require-aws-iam-or-aws-signature-version-4).
   * The class comment describing this as needing SigV4 was written against
   * pre-2023 SP-API and is out of date — _getAccessToken() above already
   * does everything auth-wise that's actually required. */
  /** Live create runs lookup-before-create with 3 tries and backoff (lib/channels/createGuard.js). Dry runs and unconfigured calls are unchanged. */
  async createListing(inventory, options = {}) {
    if ((options.dryRun ?? true) || !inventory?.sku || !inventory?.title || !inventory?.sellerId || !inventory?.marketplaceId || !inventory?.tenantId) {
      return this._createListingNow(inventory, options);
    }
    const outcome = await guardedCreate({
      findExisting: () => this._findExistingItem(inventory),
      create: () => this._createListingNow(inventory, options),
      sleep: options.sleep,
    });
    return { ...outcome.value, reused: outcome.reused, attempts: outcome.attempts };
  }

  /** SP-API Listings Items is keyed by seller + SKU: 200 means the listing exists, 404 means it does not. */
  async _findExistingItem(inventory) {
    const { token } = await this._getAccessToken(inventory.tenantId);
    const endpoint = `https://sellingpartnerapi-na.amazon.com/listings/2021-08-01/items/${encodeURIComponent(inventory.sellerId)}/${encodeURIComponent(inventory.sku)}?marketplaceIds=${encodeURIComponent(inventory.marketplaceId)}&includedData=summaries`;
    let res;
    try {
      res = await fetch(endpoint, { headers: { "x-amz-access-token": token, Accept: "application/json" }, signal: AbortSignal.timeout(15_000) });
    } catch (err) {
      throw new AmazonListingError("lookup_failed", `Amazon listing lookup failed: ${err.message}`, { statusCode: 502, step: "lookup" });
    }
    if (res.status === 404) return null;
    if (!res.ok) throw new AmazonListingError("lookup_failed", `Amazon listing lookup failed (HTTP ${res.status})`, { statusCode: res.status, step: "lookup" });
    return { live: true, result: { ok: true, dry_run: false, published: true, sku: inventory.sku, listingId: inventory.sku, reused: true } };
  }

  async _createListingNow(inventory, options = {}) {
    const { dryRun = true } = options;

    if (!inventory.sku || !inventory.title) {
      throw new AmazonListingError("missing_fields", "SKU and title are required", { statusCode: 400 });
    }
    if (dryRun && (!inventory.sellerId || !inventory.marketplaceId)) {
      const missing = ["sellerId", "marketplaceId"].filter((key) => !inventory[key]);
      return {
        ok: true,
        dry_run: true,
        published: false,
        missing,
        payload: {
          sku: inventory.sku,
          title: inventory.title,
          description: inventory.description || "",
          price: inventory.price ?? null,
          quantity: inventory.quantity ?? null,
        },
        note: "Dry run only. A live Amazon listing still needs a seller id and marketplace id.",
      };
    }
    if (!inventory.sellerId || !inventory.marketplaceId) {
      throw new AmazonListingError(
        "missing_fields",
        "sellerId and marketplaceId are required — SP-API's Listings Items endpoint is scoped per-seller and per-marketplace with no safe default.",
        { statusCode: 400 },
      );
    }

    const marketplaceId = inventory.marketplaceId;
    const productType = inventory.productType || "PRODUCT";
    const attributes = {
      condition_type: [{ value: inventory.condition || "new_new", marketplace_id: marketplaceId }],
      item_name: [{ value: inventory.title, language_tag: "en_US", marketplace_id: marketplaceId }],
    };
    if (inventory.description) {
      attributes.product_description = [{ value: inventory.description, language_tag: "en_US", marketplace_id: marketplaceId }];
    }
    if (inventory.imageUrl) {
      attributes.main_product_image_locator = [{ media_location: inventory.imageUrl, marketplace_id: marketplaceId }];
    }
    if (inventory.price != null) {
      attributes.purchasable_offer = [
        {
          marketplace_id: marketplaceId,
          currency: inventory.currency || "USD",
          our_price: [{ schedule: [{ value_with_tax: Number(inventory.price) }] }],
        },
      ];
    }
    if (inventory.quantity != null) {
      attributes.fulfillment_availability = [{ fulfillment_channel_code: "DEFAULT", quantity: inventory.quantity }];
    }

    const productBody = { productType, requirements: "LISTING", attributes };

    if (dryRun) {
      return {
        ok: true,
        dry_run: true,
        published: false,
        payload: productBody,
        would_put_to: `https://sellingpartnerapi-na.amazon.com/listings/2021-08-01/items/${inventory.sellerId}/${encodeURIComponent(inventory.sku)}?marketplaceIds=${marketplaceId}`,
        note: "productType defaults to the generic \"PRODUCT\" — real Amazon categories require category-specific attributes from the Product Type Definitions API beyond what's set here.",
      };
    }

    const { token } = await this._getAccessToken(inventory.tenantId);
    if (!token) {
      throw new AmazonListingError("amazon_not_connected", "Amazon Seller Central account not connected", { statusCode: 409 });
    }

    // SP-API is region-sharded; NA is the default here since that's the
    // only region this codebase has ever configured. EU/FE sellers would
    // need "https://sellingpartnerapi-eu.amazon.com" / "-fe" instead.
    const endpoint = `https://sellingpartnerapi-na.amazon.com/listings/2021-08-01/items/${inventory.sellerId}/${encodeURIComponent(inventory.sku)}?marketplaceIds=${marketplaceId}`;
    const putRes = await fetch(endpoint, {
      method: "PUT",
      headers: {
        "x-amz-access-token": token,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(productBody),
      signal: AbortSignal.timeout(30_000),
    });
    const putData = await putRes.json().catch(() => null);
    if (!putRes.ok || putData?.status === "REJECTED" || putData?.status === "INVALID") {
      throw new AmazonListingError(
        "product_creation_failed",
        `Amazon SP-API error: ${JSON.stringify(putData?.issues || putData) || putRes.statusText}`,
        { statusCode: putRes.status },
      );
    }

    return {
      listingId: inventory.sku,
      url: `https://sellercentral.amazon.com/skucentral?asin=&sku=${encodeURIComponent(inventory.sku)}`,
      submissionId: putData?.submissionId || null,
      status: putData?.status || null,
    };
  }
}



/** Thrown by ShopifyConnector.createListing() on any failure. Mirrors
 * EbayListingError/EtsyListingError's shape for consistent caller handling. */
class ShopifyListingError extends Error {
  constructor(code, message, { statusCode } = {}) {
    super(message);
    this.name = "ShopifyListingError";
    this.code = code;
    this.statusCode = statusCode || 502;
  }
}

/**
 * Shopify Store Admin API — per-store OAuth connection (Bearer token),
 * same shared-app / per-tenant-consent shape as eBay/Etsy/Amazon/TikTok.
 * Each tenant authorizes their own Shopify store and tokens are stored
 * encrypted per-tenant via store_marketplace_connection.
 *
 * createListing() IS implemented — see below (dry-run capable, live-tested
 * 2026-09-18 against a real store, real product created). Also supports a
 * single-store static Admin-token path (SHOPIFY_ADMIN_TOKEN, auto-refreshed
 * via client_credentials) as an alternative to full per-tenant OAuth.
 */
class ShopifyConnector extends BaseConnector {
  static ENV = ["SHOPIFY_STORE_URL", "SHOPIFY_CLIENT_ID", "SHOPIFY_CLIENT_SECRET"];
  static GRAPHQL_ENDPOINT_TEMPLATE = "https://{shop}.myshopify.com/admin/api/2024-10/graphql.json";

  constructor() {
    super("shopify");
    this._accessTokenCache = {};
  }

  async getConnectionStatus() {
    if (!this.hasRequiredEnv(ShopifyConnector.ENV)) {
      return {
        status: CONNECTION_STATUS.CONFIG_REQUIRED,
        detail: "Ready for credentials: register a custom app in your Shopify store admin, then set SHOPIFY_STORE_URL / SHOPIFY_CLIENT_ID / SHOPIFY_CLIENT_SECRET. Per-store connection happens via Connect Shopify on the Channels page.",
      };
    }
    return { status: CONNECTION_STATUS.CONFIG_REQUIRED, detail: "App credentials present — connect a Shopify store via Connect Shopify to test a real call." };
  }

  async testConnection() {
    // Static-key path first: a single-store owner with an Admin API access
    // token doesn't need the OAuth CLIENT_ID/SECRET dance. authenticate()
    // makes a real read-only call, so prefer it when both static vars are set.
    if (this.hasRequiredEnv(["SHOPIFY_STORE_URL", "SHOPIFY_ADMIN_TOKEN"])) {
      const result = await this.authenticate();
      return result.connected
        ? { status: CONNECTION_STATUS.CONNECTED, detail: result.detail }
        : { status: CONNECTION_STATUS.CONFIG_REQUIRED, detail: result.detail };
    }
    if (!this.hasRequiredEnv(ShopifyConnector.ENV)) {
      return { status: CONNECTION_STATUS.CONFIG_REQUIRED, detail: "SHOPIFY_STORE_URL, SHOPIFY_CLIENT_ID, and SHOPIFY_CLIENT_SECRET are all required (or set SHOPIFY_STORE_URL + SHOPIFY_ADMIN_TOKEN for static-key auth)." };
    }
    return { status: CONNECTION_STATUS.CONFIG_REQUIRED, detail: "App credentials present. Shopify stores connect per-store — connect your store to verify a real connection." };
  }

  /** Live probe against THIS tenant's own connection — via
   * _getAccessToken(tenantId), which already resolves (in order) a cached
   * token, the tenant's own OAuth-connected store, or the single-store
   * static SHOPIFY_ADMIN_TOKEN fallback. Covers the "which one exists
   * today" question directly: the `source` field on the cached token says
   * whether this tenant is on tenant_oauth or still riding the shared
   * static_admin_token path. Used by the Connected Accounts page. */
  async testTenantConnection(tenantId) {
    let cached;
    try {
      cached = await this._getAccessToken(tenantId);
    } catch (err) {
      return { status: CONNECTION_STATUS.NOT_CONNECTED, detail: err.message };
    }
    const origin = cached.source === "tenant_oauth"
      ? `https://${cached.accountIdentifier}`
      : (() => { try { return ShopifyConnector.normalizeStoreOrigin(process.env.SHOPIFY_STORE_URL); } catch (err) { return null; } })();
    if (!origin) {
      return { status: CONNECTION_STATUS.CONFIG_REQUIRED, detail: "Shopify token found, but no store domain to call it against." };
    }
    try {
      const res = await fetch(`${origin}/admin/api/2024-10/shop.json`, {
        headers: { "X-Shopify-Access-Token": cached.token },
        signal: AbortSignal.timeout(10_000),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        return { status: CONNECTION_STATUS.CONFIG_REQUIRED, detail: `Token stored, but Shopify rejected it (HTTP ${res.status}) — reconnect Shopify.` };
      }
      return {
        status: CONNECTION_STATUS.CONNECTED,
        detail: `Your Shopify store is connected ("${body?.shop?.name || origin}", via ${cached.source === "tenant_oauth" ? "your own OAuth connection" : "the shared store admin token"}).`,
        source: cached.source,
      };
    } catch (err) {
      return {
        status: CONNECTION_STATUS.CONFIG_REQUIRED,
        detail: err.name === "TimeoutError" ? "Shopify did not respond within 10s" : `Shopify request failed: ${err.message}`,
      };
    }
  }

  /** SHOPIFY_STORE_URL may be given as a bare domain
   * ("your-store.myshopify.com") or a full origin — normalize to an origin
   * so callers can build `${origin}/admin/api/...` paths consistently. */
  static normalizeStoreOrigin(raw) {
    const withProtocol = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
    const url = new URL(withProtocol);
    if (url.protocol !== "https:") {
      throw new Error("SHOPIFY_STORE_URL must use https:// — the admin token would leak over plain HTTP.");
    }
    return url.origin;
  }

  /** Rewrites SHOPIFY_ADMIN_TOKEN (and its expiry) in .env.local in place,
   * touching no other line. Appends the keys if they aren't present yet.
   * Best-effort: a write failure is logged, never thrown — a refreshed
   * token that's live in process.env for THIS run must not be discarded
   * just because persisting it to disk failed (e.g. read-only filesystem
   * in some deploy targets). */
  static _persistAdminToken(token, expiresAt) {
    const envPath = path.join(process.cwd(), ".env.local");
    let content = "";
    try {
      content = fs.readFileSync(envPath, "utf8");
    } catch {
      content = "";
    }
    const upsert = (src, key, line) => {
      const re = new RegExp(`^${key}=.*$`, "m");
      if (re.test(src)) return src.replace(re, line);
      const sep = src === "" || src.endsWith("\n") ? "" : "\n";
      return `${src}${sep}${line}\n`;
    };
    content = upsert(content, "SHOPIFY_ADMIN_TOKEN", `SHOPIFY_ADMIN_TOKEN="${token}"`);
    content = upsert(content, "SHOPIFY_ADMIN_TOKEN_EXPIRES_AT", `SHOPIFY_ADMIN_TOKEN_EXPIRES_AT=${expiresAt}`);
    try {
      fs.writeFileSync(envPath, content, "utf8");
    } catch (err) {
      console.error("[ShopifyConnector] Failed to persist refreshed SHOPIFY_ADMIN_TOKEN to .env.local:", err.message);
    }
  }

  /** Requests a brand-new Admin API access token via the client_credentials
   * grant (the same call Dev-Dashboard-created custom apps require — these
   * tokens expire in ~24h, unlike legacy custom apps' permanent tokens).
   * Updates process.env for the rest of this process immediately and
   * persists to .env.local so a restart doesn't lose it either. */
  async _refreshAdminToken() {
    if (!this.hasRequiredEnv(["SHOPIFY_STORE_URL", "SHOPIFY_CLIENT_ID", "SHOPIFY_CLIENT_SECRET"])) {
      throw new Error(
        "Cannot refresh SHOPIFY_ADMIN_TOKEN — SHOPIFY_CLIENT_ID and SHOPIFY_CLIENT_SECRET are required to request a new one.",
      );
    }
    const origin = ShopifyConnector.normalizeStoreOrigin(process.env.SHOPIFY_STORE_URL);
    const res = await fetch(`${origin}/admin/oauth/access_token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "client_credentials",
        client_id: process.env.SHOPIFY_CLIENT_ID,
        client_secret: process.env.SHOPIFY_CLIENT_SECRET,
      }),
      signal: AbortSignal.timeout(10_000),
    });
    const body = await res.json().catch(() => null);
    if (!res.ok || !body?.access_token) {
      throw new Error(
        `Shopify token refresh failed (HTTP ${res.status}): ${body?.error_description || body?.error || res.statusText}`,
      );
    }
    const expiresAt = Date.now() + (body.expires_in || 86399) * 1000;
    process.env.SHOPIFY_ADMIN_TOKEN = body.access_token;
    process.env.SHOPIFY_ADMIN_TOKEN_EXPIRES_AT = String(expiresAt);
    ShopifyConnector._persistAdminToken(body.access_token, expiresAt);
    return body.access_token;
  }

  /** Returns a live SHOPIFY_ADMIN_TOKEN, refreshing first when it's missing,
   * within 5 minutes of its recorded expiry, or when the caller already
   * knows the current one was rejected (forceRefresh, e.g. after a 401). */
  async _getValidAdminToken(forceRefresh = false) {
    const REFRESH_MARGIN_MS = 5 * 60 * 1000;
    const expiresAt = Number(process.env.SHOPIFY_ADMIN_TOKEN_EXPIRES_AT) || 0;
    const stale = !process.env.SHOPIFY_ADMIN_TOKEN || Date.now() > expiresAt - REFRESH_MARGIN_MS;
    if (forceRefresh || stale) {
      await this._refreshAdminToken();
    }
    return process.env.SHOPIFY_ADMIN_TOKEN;
  }

  /** Static-key auth check for a store's own Admin API access token —
   * separate from the per-tenant OAuth flow above (SHOPIFY_CLIENT_ID/
   * SECRET), for the common case of a single store owner who already has a
   * custom app's Admin API access token and doesn't need the OAuth consent
   * dance. Reuses SHOPIFY_STORE_URL (the same variable createListing()
   * already reads) rather than introducing a second variable for the same
   * value. Read-only: GET shop.json only, never creates/updates/deletes
   * anything. Auto-refreshes the token (before expiry, or on a live 401)
   * via the app's own CLIENT_ID/CLIENT_SECRET — no manual steps. */
  async authenticate() {
    if (
      !this.hasRequiredEnv(["SHOPIFY_STORE_URL", "SHOPIFY_ADMIN_TOKEN"]) &&
      !this.hasRequiredEnv(["SHOPIFY_STORE_URL", "SHOPIFY_CLIENT_ID", "SHOPIFY_CLIENT_SECRET"])
    ) {
      return { connected: false, detail: "Missing SHOPIFY_STORE_URL and/or SHOPIFY_ADMIN_TOKEN (or CLIENT_ID/CLIENT_SECRET to obtain one)" };
    }
    let origin;
    try {
      origin = ShopifyConnector.normalizeStoreOrigin(process.env.SHOPIFY_STORE_URL);
    } catch (err) {
      return { connected: false, detail: err.message };
    }
    const attempt = async (token) =>
      fetch(`${origin}/admin/api/2024-10/shop.json`, {
        headers: { "X-Shopify-Access-Token": token },
        signal: AbortSignal.timeout(10_000),
      });
    try {
      let token = await this._getValidAdminToken();
      let res = await attempt(token);
      if (res.status === 401) {
        // Current token was rejected live — refresh once and retry before
        // giving up, exactly the "on a 401" trigger this method promises.
        token = await this._getValidAdminToken(true);
        res = await attempt(token);
      }
      const body = await res.json().catch(() => null);
      return res.ok
        ? { connected: true, detail: `Authenticated to store "${body?.shop?.name || origin}"` }
        : { connected: false, detail: `Shopify auth failed (HTTP ${res.status}): ${body?.errors || res.statusText}` };
    } catch (err) {
      return {
        connected: false,
        detail: err.name === "TimeoutError" ? "Shopify did not respond within 10s" : `Shopify request failed: ${err.message}`,
      };
    }
  }

  async _getTenantConnection(tenantId) {
    if (!tenantId) return null;
    const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!serviceKey) {
      throw new ShopifyListingError(
        "service_role_key_missing",
        "SUPABASE_SERVICE_ROLE_KEY is not configured — cannot look up a tenant's own Shopify connection.",
        { statusCode: 500 },
      );
    }
    const headers = {
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
      "Content-Type": "application/json",
    };
    const tokenRes = await fetch(`${process.env.SUPABASE_URL}/rest/v1/rpc/get_decrypted_marketplace_token`, {
      method: "POST", headers,
      body: JSON.stringify({ p_tenant_id: tenantId, p_marketplace: "shopify", p_environment: "production" }),
    });
    if (!tokenRes.ok) {
      throw new ShopifyListingError(
        "tenant_token_lookup_failed", `Failed to look up tenant's Shopify connection (HTTP ${tokenRes.status})`,
        { statusCode: 502 },
      );
    }
    const accessToken = await tokenRes.json();
    if (!accessToken) return null;

    // Best-effort: the connected store's domain, stored as account_identifier
    // on the connection row (set by pages/api/channels/shopify/callback.js).
    // createListing() needs this to target the RIGHT store instead of the
    // single shared SHOPIFY_STORE_URL env var — but a lookup failure here
    // must never block listing creation, only fall back to that env var.
    let accountIdentifier = null;
    try {
      const rowRes = await fetch(
        `${process.env.SUPABASE_URL}/rest/v1/tenant_marketplace_connections?tenant_id=eq.${tenantId}&marketplace=eq.shopify&environment=eq.production&select=account_identifier`,
        { headers },
      );
      if (rowRes.ok) {
        const rows = await rowRes.json();
        accountIdentifier = rows?.[0]?.account_identifier || null;
      }
    } catch {
      // Non-fatal — createListing() falls back to SHOPIFY_STORE_URL.
    }

    return { accessToken, accountIdentifier };
  }

  async _getAccessToken(tenantId) {
    const now = Date.now();
    const cacheKey = tenantId || "__shared__";
    if (this._accessTokenCache?.[cacheKey] && now < this._accessTokenCache[cacheKey].expiresAt) {
      return this._accessTokenCache[cacheKey];
    }

    const conn = await this._getTenantConnection(tenantId);
    if (conn) {
      // Shopify per-tenant OAuth tokens don't expire — once issued, they're
      // valid until the custom app is deleted or the token is regenerated.
      // Cache indefinitely.
      const cached = {
        token: conn.accessToken,
        accountIdentifier: conn.accountIdentifier,
        expiresAt: now + (365 * 24 * 60 * 60 * 1000),
        source: "tenant_oauth",
      };
      this._accessTokenCache[cacheKey] = cached;
      return cached;
    }

    // No per-tenant OAuth connection — fall back to the single-store static
    // Admin token path (auto-refreshed via client_credentials, unlike the
    // tenant path above). This is the common single-store-owner case this
    // session set up: SHOPIFY_STORE_URL + SHOPIFY_ADMIN_TOKEN.
    if (
      this.hasRequiredEnv(["SHOPIFY_STORE_URL", "SHOPIFY_ADMIN_TOKEN"]) ||
      this.hasRequiredEnv(["SHOPIFY_STORE_URL", "SHOPIFY_CLIENT_ID", "SHOPIFY_CLIENT_SECRET"])
    ) {
      const token = await this._getValidAdminToken();
      const cached = {
        token,
        accountIdentifier: null, // createListing() falls back to SHOPIFY_STORE_URL for this source
        expiresAt: Number(process.env.SHOPIFY_ADMIN_TOKEN_EXPIRES_AT) || now,
        source: "static_admin_token",
      };
      this._accessTokenCache[cacheKey] = cached;
      return cached;
    }

    throw new ShopifyListingError("shopify_not_connected", "This account hasn't connected Shopify yet.", { statusCode: 409 });
  }

  /** @param {boolean} [options.dryRun=true] Defaults to true — matches every
   *   other connector in this file. Creating a real product requires
   *   explicitly passing dryRun:false. Dry-run builds and returns the exact
   *   payload that would be POSTed, without any network call. */
  async createListing(inventory, options = {}) {
    const { dryRun = true } = options;

    if (!inventory.sku || !inventory.title) {
      throw new ShopifyListingError("missing_fields", "SKU and title are required", { statusCode: 400 });
    }

    const productBody = {
      product: {
        title: inventory.title,
        body_html: inventory.description || "",
        // Real brand when the listing has one; Shopify shows it as the
        // product's vendor and TikTok reads it as the brand.
        vendor: (typeof inventory.brand === "string" && inventory.brand.trim()) || "Boss Listers",
        ...(inventory.status === "draft" ? { status: "draft" } : {}),
      },
    };

    if (inventory.sku) {
      productBody.product.variants = [
        {
          sku: inventory.sku,
          price: inventory.price ? String(inventory.price) : "0.00",
          quantity: inventory.quantity || 1,
        },
      ];
    }

    // BossListers inventory rows keep the photo in `image_url` (snake case); callers
    // that build the payload by hand use `imageUrl` / `images`. Accept all three, and
    // swap eBay's 140px thumbnail links for the full-size photo.
    if (Array.isArray(inventory.images) && inventory.images.length > 0) {
      productBody.product.images = inventory.images.map((img) => ({
        src: ShopifyConnector.fullSizeImage(typeof img === "string" ? img : img.src || img.url),
      }));
    } else if (inventory.imageUrl || inventory.image_url) {
      productBody.product.images = [{ src: ShopifyConnector.fullSizeImage(inventory.imageUrl || inventory.image_url) }];
    }

    if (dryRun) {
      // Resolve which store URL a real call would target, same fallback
      // order as the live path below, without requiring a live token.
      let previewStoreUrl = process.env.SHOPIFY_STORE_URL || null;
      try {
        if (previewStoreUrl) previewStoreUrl = ShopifyConnector.normalizeStoreOrigin(previewStoreUrl);
      } catch {
        // leave as-is; this is a preview only
      }
      return {
        ok: true,
        dry_run: true,
        published: false,
        payload: productBody,
        would_post_to: previewStoreUrl ? `${previewStoreUrl}/admin/api/2024-10/products.json` : null,
      };
    }

    const { token, accountIdentifier } = await this._getAccessToken(inventory.tenantId);
    if (!token) {
      throw new ShopifyListingError("shopify_not_connected", "Shopify store not connected", { statusCode: 409 });
    }

    // Target the connected store's own domain, not the single shared env
    // var — a tenant's connection can be to any store, and posting to
    // SHOPIFY_STORE_URL with THEIR token would hit the wrong shop. Falls
    // back to SHOPIFY_STORE_URL if account_identifier is missing/invalid so
    // a lookup gap never blocks listing creation outright.
    let storeUrl;
    try {
      if (!accountIdentifier) throw new Error("no account_identifier on connection");
      storeUrl = ShopifyConnector.normalizeStoreOrigin(accountIdentifier);
    } catch {
      storeUrl = process.env.SHOPIFY_STORE_URL;
    }
    if (!storeUrl) {
      throw new ShopifyListingError("store_url_missing", "SHOPIFY_STORE_URL not configured", { statusCode: 500 });
    }

    const endpoint = `${storeUrl}/admin/api/2024-10/products.json`;
    // Shopify's REST Admin API takes the token via X-Shopify-Access-Token,
    // not an Authorization: Bearer header — fixed here (was previously
    // wrong and would have failed live regardless of token validity).
    const post = async (tok) =>
      fetch(endpoint, {
        method: "POST",
        headers: {
          "X-Shopify-Access-Token": tok,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(productBody),
        signal: AbortSignal.timeout(30_000),
      });

    let createRes = await post(token);
    if (createRes.status === 401 && this._accessTokenCache[inventory.tenantId || "__shared__"]?.source === "static_admin_token") {
      // Static token was rejected live (expired or revoked) — refresh once
      // via client_credentials and retry before failing the whole call.
      const freshToken = await this._getValidAdminToken(true);
      this._accessTokenCache[inventory.tenantId || "__shared__"] = {
        token: freshToken,
        accountIdentifier: null,
        expiresAt: Number(process.env.SHOPIFY_ADMIN_TOKEN_EXPIRES_AT) || Date.now(),
        source: "static_admin_token",
      };
      createRes = await post(freshToken);
    }

    const createData = await createRes.json();
    if (!createRes.ok) {
      throw new ShopifyListingError(
        "product_creation_failed",
        `Shopify API error: ${createData.errors?.toString() || createRes.statusText}`,
        { statusCode: createRes.status },
      );
    }

    const productId = createData.product.id;
    const result = { listingId: String(productId), url: `${storeUrl}/admin/products/${productId}` };
    if (options.setStock !== false) {
      result.stock = await this._setStock(storeUrl, token, createData.product, inventory.quantity);
    }
    // Active products only: TikTok ignores drafts, and publishing a draft is pointless.
    if (inventory.status !== "draft" && options.publishToSocial !== false) {
      result.channels = await this._publishToSocialChannels(storeUrl, token, productId);
    }
    return result;
  }

  /** eBay stores thumbnails as .../s-l140.jpg; the same path with s-l1600 is the
   * full-size photo. Any other URL is returned unchanged. */
  static fullSizeImage(url) {
    if (typeof url !== "string") return url;
    return /^https:\/\/i\.ebayimg\.com\//.test(url) ? url.replace(/\/s-l\d+(\.[a-z]+)$/i, "/s-l1600$1") : url;
  }

  /** Turns on Shopify inventory tracking for the product's variant and sets the
   * available count. Shopify's product-create call ignores a variant "quantity",
   * so without this the product is untracked (sells unlimited) and shows 0 in
   * stock. Best-effort: reported as { set, available?, reason? }, never throws. */
  async _setStock(storeUrl, token, product, quantity) {
    const qty = Number(quantity);
    if (!Number.isInteger(qty) || qty < 0) return { set: false, reason: "no_integer_quantity" };
    const headers = { "X-Shopify-Access-Token": token, "Content-Type": "application/json" };
    // GraphQL, not the REST variant.inventory_management flag: Shopify accepts that
    // PUT but leaves the inventory item untracked, so the later stock set fails with
    // HTTP 422 "Inventory item does not have inventory tracking enabled".
    const gql = async (query, variables) => {
      const res = await fetch(`${storeUrl}/admin/api/2025-01/graphql.json`, {
        method: "POST",
        headers,
        body: JSON.stringify({ query, variables }),
        signal: AbortSignal.timeout(20_000),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json.errors) throw new Error(`graphql HTTP ${res.status} ${JSON.stringify(json.errors || json).slice(0, 160)}`);
      return json.data;
    };
    const failOnUserErrors = (step, payload) => {
      const errs = payload && payload.userErrors;
      if (errs && errs.length) throw new Error(`${step}: ${errs.map((e) => e.message).join("; ")}`);
    };
    try {
      const variant = product.variants && product.variants[0];
      if (!variant) return { set: false, reason: "no_variant" };
      const inventoryItemId = `gid://shopify/InventoryItem/${variant.inventory_item_id}`;
      const track = await gql(
        "mutation($id: ID!, $input: InventoryItemInput!) { inventoryItemUpdate(id: $id, input: $input) { inventoryItem { id tracked } userErrors { message } } }",
        { id: inventoryItemId, input: { tracked: true } },
      );
      failOnUserErrors("enable tracking", track.inventoryItemUpdate);
      const { locations } = await gql("{ locations(first: 10) { nodes { id isActive } } }");
      const location = (locations.nodes || []).find((l) => l.isActive) || (locations.nodes || [])[0];
      if (!location) return { set: false, reason: "no_location" };
      const stock = await gql(
        "mutation($input: InventorySetQuantitiesInput!) { inventorySetQuantities(input: $input) { userErrors { message } } }",
        { input: { name: "available", reason: "correction", ignoreCompareQuantity: true, quantities: [{ inventoryItemId, locationId: location.id, quantity: qty }] } },
      );
      failOnUserErrors("set quantity", stock.inventorySetQuantities);
      return { set: true, available: qty };
    } catch (err) {
      return { set: false, reason: err.message };
    }
  }

  /** Publishes a product to the store's social sales channels (TikTok, and
   * Facebook & Instagram) so those apps import it. Best-effort: a failure
   * here never fails the listing; it is reported per channel as
   * { published, reason? }. Channels not installed on the store are reported
   * as { published:false, reason:"channel_not_installed" }. */
  async _publishToSocialChannels(storeUrl, token, productId) {
    const CHANNELS = { tiktok: /tiktok/i, facebookInstagram: /facebook|instagram/i };
    const gql = async (query, variables) => {
      const res = await fetch(`${storeUrl}/admin/api/2024-10/graphql.json`, {
        method: "POST",
        headers: { "X-Shopify-Access-Token": token, "Content-Type": "application/json" },
        body: JSON.stringify({ query, variables }),
        signal: AbortSignal.timeout(20_000),
      });
      return res.json();
    };
    try {
      const pubs = await gql("{ publications(first: 50) { nodes { id name } } }");
      if (pubs.errors) {
        const reason = pubs.errors[0]?.message || "publications_query_failed";
        return Object.fromEntries(Object.keys(CHANNELS).map((k) => [k, { published: false, reason }]));
      }
      const nodes = pubs.data?.publications?.nodes || [];
      const result = {};
      for (const [key, re] of Object.entries(CHANNELS)) {
        const pub = nodes.find((n) => re.test(n.name));
        if (!pub) {
          result[key] = { published: false, reason: "channel_not_installed" };
          continue;
        }
        const out = await gql(
          "mutation($id: ID!, $input: [PublicationInput!]!) { publishablePublish(id: $id, input: $input) { userErrors { message } } }",
          { id: `gid://shopify/Product/${productId}`, input: [{ publicationId: pub.id }] },
        );
        const err = out.errors?.[0]?.message || out.data?.publishablePublish?.userErrors?.[0]?.message;
        result[key] = err ? { published: false, reason: err } : { published: true };
      }
      return result;
    } catch (err) {
      return Object.fromEntries(Object.keys(CHANNELS).map((k) => [k, { published: false, reason: err.message }]));
    }
  }

  /** Fetches all products from the connected Shopify store. Returns array
   * of normalized products { sku, title, description, price, quantity, image_url, condition }.
   * Uses REST API pagination (cursor-based) to handle stores with 100+ products. */
  async fetchProducts(tenantId) {
    const { token, accountIdentifier } = await this._getAccessToken(tenantId);
    if (!token) {
      throw new ShopifyListingError("shopify_not_connected", "Shopify store not connected", { statusCode: 409 });
    }

    let storeUrl;
    try {
      if (!accountIdentifier) throw new Error("no account_identifier on connection");
      storeUrl = ShopifyConnector.normalizeStoreOrigin(accountIdentifier);
    } catch {
      storeUrl = process.env.SHOPIFY_STORE_URL;
    }
    if (!storeUrl) {
      throw new ShopifyListingError("store_url_missing", "SHOPIFY_STORE_URL not configured", { statusCode: 500 });
    }

    const products = [];
    let nextUrl = `${storeUrl}/admin/api/2024-10/products.json?limit=250&fields=id,title,bodyHtml,vendor,status,variants,images`;

    while (nextUrl) {
      const res = await fetch(nextUrl, {
        headers: { "X-Shopify-Access-Token": token },
        signal: AbortSignal.timeout(15_000),
      });

      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new ShopifyListingError(
          "fetch_products_failed",
          `Shopify API error: ${body?.errors?.toString() || res.statusText}`,
          { statusCode: res.status },
        );
      }

      const data = await res.json();
      const shopifyProducts = data.products || [];

      for (const product of shopifyProducts) {
        if (product.status === "archived") continue; // Skip archived products

        for (const variant of product.variants || []) {
          // Each variant becomes a separate SKU in BossListers
          const imageUrl = product.images?.[0]?.src || null;
          products.push({
            sku: variant.sku || `${product.id}-${variant.id}`,
            title: product.title,
            description: product.bodyHtml || null,
            price: parseFloat(variant.price) || 0,
            quantity: variant.inventory_quantity || 0,
            image_url: imageUrl,
            condition: "new",
            source: "shopify",
            shopify_product_id: String(product.id),
            shopify_variant_id: String(variant.id),
          });
        }
      }

      // Check for pagination link in Link header (Shopify uses cursor-based pagination)
      const linkHeader = res.headers.get("link") || "";
      nextUrl = null;
      if (linkHeader) {
        const nextMatch = linkHeader.match(/<([^>]+)>;\s*rel="next"/);
        if (nextMatch) {
          nextUrl = nextMatch[1];
        }
      }
    }

    return products;
  }
}

const { BonanzaConnector, BonanzaListingError } = require("./BonanzaConnector");
const { TikTokShopConnector, TikTokShopListingError } = require("./TikTokShopConnector");
const { WhatnotConnector, WhatnotListingError } = require("./WhatnotConnector");
const { MercariConnector, MercariListingError } = require("./MercariConnector");
const { PoshmarkConnector, PoshmarkListingError } = require("./PoshmarkConnector");
const { DepopConnector, DepopListingError } = require("./DepopConnector");
const { SnapchatShopConnector, SnapchatShopListingError } = require("./SnapchatShopConnector");
const { TwitterCommerceConnector, TwitterCommerceListingError } = require("./TwitterCommerceConnector");
const { PinterestShopConnector, PinterestShopListingError } = require("./PinterestShopConnector");

/**
 * Saved details for a tenant's store connection (seller ID, shop cipher, ...), read with the
 * service role key. Returns null when the tenant has no such connection. The write side is
 * store_marketplace_connection's p_metadata, set at connect time.
 */
async function readTenantConnectionMetadata(marketplace, tenantId) {
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!serviceKey || !tenantId) return null;
  const res = await fetch(`${process.env.SUPABASE_URL}/rest/v1/rpc/get_marketplace_connection_metadata`, {
    method: "POST",
    headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ p_tenant_id: tenantId, p_marketplace: marketplace, p_environment: "production" }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`Connection lookup failed (HTTP ${res.status})`);
  const metadata = await res.json().catch(() => null);
  return metadata && typeof metadata === "object" ? metadata : null;
}

module.exports = {
  readTenantConnectionMetadata,
  EbayConnector, EbayListingError,
  EtsyConnector, EtsyListingError,
  FacebookConnector, FacebookListingError,
  InstagramConnector, InstagramListingError,
  BonanzaConnector, BonanzaListingError,
  ShopifyConnector, ShopifyListingError,
  WooCommerceConnector, WooCommerceListingError,
  AmazonConnector, AmazonListingError,
  TikTokShopConnector, TikTokShopListingError,
  WhatnotConnector, WhatnotListingError,
  MercariConnector, MercariListingError,
  PoshmarkConnector, PoshmarkListingError,
  DepopConnector, DepopListingError,
  SnapchatShopConnector, SnapchatShopListingError,
  TwitterCommerceConnector, TwitterCommerceListingError,
  PinterestShopConnector, PinterestShopListingError
};

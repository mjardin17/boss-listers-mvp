// lib/channels/PinterestShopConnector.js
// Pinterest Shop — Visual discovery shopping
const { BaseConnector, CONNECTION_STATUS } = require("./connector");
const { resolvePinterestCredentials, pinterestEnvironment, pinterestProfile, pinterestFailure, pinterestProviderError } = require("../pinterestTenant");

class PinterestShopListingError extends Error {
  constructor(code, message, { statusCode } = {}) {
    super(message);
    this.name = "PinterestShopListingError";
    this.code = code;
    this.statusCode = statusCode || 502;
  }
}

class PinterestShopConnector extends BaseConnector {
  constructor() {
    super("pinterest_shop");
  }

  static ENV = ["PINTEREST_ACCESS_TOKEN", "PINTEREST_BUSINESS_ID"];

  static accessToken(env = process.env) {
    return env.PINTEREST_ACCESS_TOKEN || env.PINTEREST_TOKEN || "";
  }

  async resolveAuth({ tenantId = null, env = process.env, fetchImpl = fetch } = {}) {
    try {
      const resolved = await resolvePinterestCredentials(tenantId, { env, fetchImpl });
      if (resolved?.accessToken) return resolved;
    } catch (error) {
      if (["trial", "app_access", "missing_permission", "environment_mismatch", "expired"].includes(error?.reasonCode)) throw error;
      // Fall back to direct env token if credential store is unavailable.
    }
    const token = PinterestShopConnector.accessToken(env);
    if (!token) return null;
    return {
      accessToken: token,
      boardId: env.PINTEREST_BOARD_ID || null,
      source: "env",
    };
  }

  async getConnectionStatus({ tenantId = null, env = process.env, fetchImpl = fetch } = {}) {
    let auth;
    try { auth = await this.resolveAuth({ tenantId, env, fetchImpl }); }
    catch (error) {
      const failure = pinterestFailure(error, "Pinterest could not verify this login. Try again shortly.");
      return { status: CONNECTION_STATUS.CONFIG_REQUIRED, detail: failure.detail, ...(failure.fixUrl ? { fixUrl: failure.fixUrl } : {}) };
    }
    if (!auth?.accessToken) {
      return {
        status: CONNECTION_STATUS.AWAITING_APPROVAL,
        detail: "Connect Pinterest Business account for shopping pins",
      };
    }

    try {
      await pinterestProfile(auth.accessToken, pinterestEnvironment(auth.apiEnvironment || env.PINTEREST_API_ENV), { fetchImpl, scopes: auth.scopes });
      return { status: CONNECTION_STATUS.CONNECTED, detail: "Connected to Pinterest Shop" };
    } catch (err) {
      const failure = pinterestFailure(err, "Pinterest could not verify this login. Try again shortly.");
      return { status: CONNECTION_STATUS.CONFIG_REQUIRED, detail: failure.detail, ...(failure.fixUrl ? { fixUrl: failure.fixUrl } : {}) };
    }
  }

  async createListing(product, { dryRun = false, tenantId = null, env = process.env, fetchImpl = fetch } = {}) {
    if (!product || !product.title || !product.image_url || !product.url) throw new PinterestShopListingError("invalid_product", "Pinterest pins require a title, public image URL, and destination URL", { statusCode: 400 });
    const auth = await this.resolveAuth({ tenantId, env, fetchImpl });
    const boardId = auth?.boardId || (auth?.source === "env" ? env.PINTEREST_BOARD_ID : "") || "";
    if (!auth?.accessToken || !boardId) throw new PinterestShopListingError("config_required", "Connect Pinterest and choose a board in Connected accounts.", { statusCode: 503 });
    if (dryRun) {
      return {
        ok: true,
        would_post_to: "https://pinterest.com/business",
        payload: {
          title: product.title.slice(0, 120),
          description: product.description?.slice(0, 1000),
          price: product.price,
          image_url: product.image_url,
          board_id: boardId,
        },
      };
    }

    try {
      const apiBase = auth.source === "store"
        ? pinterestEnvironment(auth.apiEnvironment || env.PINTEREST_API_ENV).apiBase
        : "https://api.pinterest.com/v5";
      const res = await fetchImpl(`${apiBase}/pins`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${auth.accessToken}`,
        },
        body: JSON.stringify({
          title: product.title.slice(0, 120),
          description: product.description?.slice(0, 1000),
          link: product.url || "https://shop.example.com",
          media_source: { source_type: "image_url", url: product.image_url },
          board_id: boardId,
        }),
        signal: AbortSignal.timeout(15_000),
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw pinterestProviderError(res.status, err, "Pinterest could not create the pin. Try again shortly.");
      }

      return res.json();
    } catch (err) {
      const failure = pinterestFailure(err, "Pinterest could not create the pin. Try again shortly.");
      throw new PinterestShopListingError(failure.reasonCode, failure.detail, { statusCode: failure.statusCode });
    }
  }
}

module.exports = { PinterestShopConnector, PinterestShopListingError };

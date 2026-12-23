// lib/channels/PinterestShopConnector.js
// Pinterest Shop — Visual discovery shopping
const { BaseConnector, CONNECTION_STATUS } = require("./connector");
const { resolvePinterestCredentials, pinterestEnvironment } = require("../pinterestTenant");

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
    } catch {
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
    const auth = await this.resolveAuth({ tenantId, env, fetchImpl });
    if (!auth?.accessToken) {
      return {
        status: CONNECTION_STATUS.AWAITING_APPROVAL,
        detail: "Connect Pinterest Business account for shopping pins",
      };
    }

    try {
      const apiBase = auth.source === "store"
        ? pinterestEnvironment(auth.apiEnvironment || env.PINTEREST_API_ENV).apiBase
        : "https://api.pinterest.com/v5";
      const res = await fetchImpl(`${apiBase}/user_account`, {
        headers: { Authorization: `Bearer ${auth.accessToken}` },
        signal: AbortSignal.timeout(10_000),
      });

      if (!res.ok) {
        return { status: CONNECTION_STATUS.CONFIG_REQUIRED, detail: "Pinterest token invalid or expired" };
      }

      return { status: CONNECTION_STATUS.CONNECTED, detail: "Connected to Pinterest Shop" };
    } catch (err) {
      return { status: CONNECTION_STATUS.CONFIG_REQUIRED, detail: err.message };
    }
  }

  async createListing(product, { dryRun = false, tenantId = null, env = process.env, fetchImpl = fetch } = {}) {
    if (!product || !product.title || !product.image_url || !product.url) throw new PinterestShopListingError("invalid_product", "Pinterest pins require a title, public image URL, and destination URL", { statusCode: 400 });
    const auth = await this.resolveAuth({ tenantId, env, fetchImpl });
    const boardId = auth?.boardId || env.PINTEREST_BOARD_ID || "";
    if (!auth?.accessToken || !boardId) throw new PinterestShopListingError("config_required", "Connect Pinterest and choose a board (or set PINTEREST_ACCESS_TOKEN / PINTEREST_TOKEN and PINTEREST_BOARD_ID)", { statusCode: 503 });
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
        throw new PinterestShopListingError("api_error", err.message || res.statusText, { statusCode: res.status });
      }

      return res.json();
    } catch (err) {
      throw new PinterestShopListingError("listing_failed", err.message, { statusCode: 502 });
    }
  }
}

module.exports = { PinterestShopConnector, PinterestShopListingError };

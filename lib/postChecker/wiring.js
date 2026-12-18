// lib/postChecker/wiring.js
// Connects the post checker service to the real repository, poster, connectors
// and trial gate. Routes call buildDeps(); tests inject their own deps instead.

const repo = require("../supabaseInventory");
const { MultiPlatformPoster } = require("../multiPlatformPoster");
const { assertListable } = require("../listingGuards");
const trial = require("../trial/trialGate");
const {
  EbayConnector,
  EtsyConnector,
  AmazonConnector,
  TikTokShopConnector,
  readTenantConnectionMetadata,
} = require("../channels/apiConnectors");
const { recordHealth } = require("../channels/connectionHealth");
const { refreshPinterestCredentialsIfNeeded } = require("../pinterestTenant");

let poster = null;
let ebay = null;
let etsy = null;
let amazon = null;
let tiktok = null;

// The post checker's store id -> the marketplace key the connection is saved under.
// TikTok Shop is saved as "tiktok-shop" (see pages/api/channels/tiktok-shop/callback.js).
const MARKETPLACE_KEY = Object.freeze({ ebay: "ebay", etsy: "etsy", amazon: "amazon", tiktok: "tiktok-shop" });

/**
 * The connector's loaders return different shapes: eBay a string, Etsy/Amazon/TikTok an
 * object { token, ... }. The checker always needs the bare token string.
 */
function tokenString(value, platform) {
  if (typeof value === "string" && value) return value;
  if (value && typeof value.token === "string" && value.token) return value.token;
  throw new Error(`${platform} returned no access token`);
}

function getPoster() {
  if (!poster) poster = new MultiPlatformPoster();
  return poster;
}

/** Per-tenant access token from the connector's own auth path. */
async function tokenFor(platform, tenantId) {
  if (platform === "ebay") {
    ebay = ebay || new EbayConnector();
    return tokenString(await ebay._getAccessToken(tenantId), platform);
  }
  if (platform === "etsy") {
    etsy = etsy || new EtsyConnector();
    return tokenString(await etsy._getAccessToken(tenantId), platform);
  }
  if (platform === "amazon") {
    amazon = amazon || new AmazonConnector();
    return tokenString(await amazon._getAccessToken(tenantId), platform);
  }
  if (platform === "tiktok") {
    tiktok = tiktok || new TikTokShopConnector();
    return tokenString(await tiktok._getAccessToken(tenantId), platform);
  }
  if (platform === "pinterest") {
    const fresh = await refreshPinterestCredentialsIfNeeded(tenantId);
    if (!fresh?.accessToken) throw new Error("Pinterest returned no access token");
    return fresh.accessToken;
  }
  throw new Error(`No token source for ${platform}`);
}

/** Saved connection details (seller ID, shop cipher) for one store. */
function connectionFor(storeId, tenantId) {
  const marketplace = MARKETPLACE_KEY[storeId];
  if (!marketplace) return Promise.resolve(null);
  return readTenantConnectionMetadata(marketplace, tenantId);
}

function buildDeps() {
  return {
    listRecords: (tenantId, opts) => repo.listPostRecords(tenantId, opts),
    getFollower: (tenantId, sku) => repo.getItemFollowerBySku(tenantId, sku),
    saveCheck: (args) => repo.saveCheckResult(args),
    markHealth: ({ tenantId, platform, status, code }) =>
      recordHealth({ platform, tenantId, status, code, now: Date.now() }),
    getProduct: (tenantId, sku) => repo.getProductForRepost(tenantId, sku),
    recordOutcome: (args) => repo.recordPostOutcome(args),
    poster: getPoster(),
    fetch: (...args) => fetch(...args),
    token: tokenFor,
    connection: connectionFor,
    env: process.env,
    assertListable,
    runFollowers: async (tenantId) => require("../itemFollowerRunner").runApprovedFollowers({ tenantId }),
    trial: {
      assertAvailable: (session) => trial.assertTrialAvailable(session, "publish"),
      record: (session, ref) => trial.recordTrialAction(session, "publish", ref),
    },
  };
}

module.exports = { buildDeps, tokenFor, tokenString, connectionFor, MARKETPLACE_KEY };

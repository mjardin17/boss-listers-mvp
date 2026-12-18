// lib/postChecker/wiring.js
// Connects the post checker service to the real repository, poster, connectors
// and trial gate. Routes call buildDeps(); tests inject their own deps instead.

const repo = require("../supabaseInventory");
const { MultiPlatformPoster } = require("../multiPlatformPoster");
const { assertListable } = require("../listingGuards");
const trial = require("../trial/trialGate");
const { EbayConnector, EtsyConnector } = require("../channels/apiConnectors");
const { recordHealth } = require("../channels/connectionHealth");

let poster = null;
let ebay = null;
let etsy = null;

function getPoster() {
  if (!poster) poster = new MultiPlatformPoster();
  return poster;
}

/** Per-tenant access token from the connector's own auth path. */
async function tokenFor(platform, tenantId) {
  if (platform === "ebay") {
    ebay = ebay || new EbayConnector();
    return ebay._getAccessToken(tenantId);
  }
  if (platform === "etsy") {
    etsy = etsy || new EtsyConnector();
    return etsy._getAccessToken(tenantId);
  }
  throw new Error(`No token source for ${platform}`);
}

function buildDeps() {
  return {
    listRecords: (tenantId, opts) => repo.listPostRecords(tenantId, opts),
    saveCheck: (args) => repo.saveCheckResult(args),
    markHealth: ({ tenantId, platform, status, code }) =>
      recordHealth({ platform, tenantId, status, code, now: Date.now() }),
    getProduct: (tenantId, sku) => repo.getProductForRepost(tenantId, sku),
    recordOutcome: (args) => repo.recordPostOutcome(args),
    poster: getPoster(),
    fetch: (...args) => fetch(...args),
    token: tokenFor,
    env: process.env,
    assertListable,
    trial: {
      assertAvailable: (session) => trial.assertTrialAvailable(session, "publish"),
      record: (session, ref) => trial.recordTrialAction(session, "publish", ref),
    },
  };
}

module.exports = { buildDeps, tokenFor };

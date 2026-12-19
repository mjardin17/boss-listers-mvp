// lib/setupGuide/siteProbe.js
// Real connection status for each selling site, for the Setup Guide.
//
// Same two checks the Connected Accounts page uses, so the guide and that page
// can never disagree:
//   1. get_marketplace_connection_status (RPC, run as the customer's own token)
//      says whether this tenant has a stored connection.
//   2. When it does, the connector's testTenantConnection() makes a real
//      authenticated API call with that tenant's token. Only that call can
//      report "connected".
//
// Connector modules are required lazily so this file (and its tests) load
// without touching the platform SDK paths.

const SITE_DEFS = Object.freeze([
  { id: "ebay", label: "eBay", rpc: "ebay", connector: "EbayConnector", syncCapable: true },
  { id: "etsy", label: "Etsy", rpc: "etsy", connector: "EtsyConnector", syncCapable: false },
  { id: "shopify", label: "Shopify", rpc: "shopify", connector: "ShopifyConnector", syncCapable: true },
  { id: "whatnot", label: "Whatnot", rpc: "whatnot", connector: "WhatnotConnector", syncCapable: true },
  { id: "tiktok-shop", label: "TikTok Shop", rpc: "tiktok-shop", connector: "TikTokShopConnector", syncCapable: false },
  { id: "amazon", label: "Amazon Seller Central", rpc: "amazon", connector: "AmazonConnector", syncCapable: false },
]);

const KNOWN_STATUSES = Object.freeze([
  "connected",
  "not_connected",
  "awaiting_approval",
  "manual_workflow",
  "configuration_required",
]);

const PROBE_TIMEOUT_MS = 10_000;

function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Timed out after ${ms / 1000}s`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function missingEnvFor(ConnectorClass, env) {
  const names = (ConnectorClass && ConnectorClass.ENV) || [];
  return names.filter((name) => !env[name]);
}

async function readConnectionRow(env, site, accessToken, fetchImpl = fetch) {
  const res = await fetchImpl(`${env.SUPABASE_URL}/rest/v1/rpc/get_marketplace_connection_status`, {
    method: "POST",
    headers: {
      apikey: env.SUPABASE_ANON_KEY,
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ p_marketplace: site.rpc }),
  });
  if (!res.ok) {
    const err = new Error(`status check failed (HTTP ${res.status})`);
    err.isStatusCheck = true;
    throw err;
  }
  const rows = await res.json();
  return Boolean(rows && rows[0] && rows[0].connected);
}

/**
 * @returns {Promise<{id, label, status, detail, missingEnv, syncCapable}>}
 * Never throws: a failed probe becomes status "error" with a reason.
 */
async function probeSite(site, { session, env = process.env, connectorFactory, fetchImpl } = {}) {
  const base = { id: site.id, label: site.label, syncCapable: site.syncCapable };
  try {
    const build = connectorFactory || ((name) => require("../channels/apiConnectors")[name]);
    const ConnectorClass = build(site.connector);
    const missingEnv = missingEnvFor(ConnectorClass, env);
    const connected = await withTimeout(readConnectionRow(env, site, session.accessToken, fetchImpl), PROBE_TIMEOUT_MS);
    if (!connected) {
      if (missingEnv.length) {
        return { ...base, status: "configuration_required", detail: "Server settings are missing.", missingEnv };
      }
      return { ...base, status: "not_connected", detail: "Not connected yet.", missingEnv: [] };
    }
    if (!ConnectorClass || typeof new ConnectorClass().testTenantConnection !== "function") {
      return { ...base, status: "error", detail: "No live check is available for this site.", missingEnv: [] };
    }
    const live = await withTimeout(new ConnectorClass().testTenantConnection(session.tenantId), PROBE_TIMEOUT_MS);
    const status = KNOWN_STATUSES.includes(live && live.status) ? live.status : "error";
    return {
      ...base,
      status,
      detail: String((live && live.detail) || (status === "connected" ? "Live check passed." : "")).slice(0, 300),
      missingEnv: status === "configuration_required" ? missingEnv : [],
    };
  } catch (err) {
    return { ...base, status: "error", detail: err.isStatusCheck ? err.message : "Could not check this site right now.", missingEnv: [] };
  }
}

async function probeAllSites(session, options = {}) {
  return Promise.all(SITE_DEFS.map((site) => probeSite(site, { ...options, session })));
}

module.exports = { SITE_DEFS, KNOWN_STATUSES, probeSite, probeAllSites };

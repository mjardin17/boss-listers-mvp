const { rest } = require("./supabaseRest");
const { upsertHealth } = require("./channels/connectionHealthStore");
const { STATUS } = require("./channels/connectionHealth");
const { EbayConnector, EtsyConnector } = require("./channels/apiConnectors");
const { WhatnotConnector } = require("./channels/WhatnotConnector");
const pinterest = require("./pinterestTenant");

function failureStatus(detail = "") {
  return /invalid_grant|expired|revoked|reconnect|unauthori[sz]ed|token.*(refused|invalid)|http (400|401|403)/i.test(String(detail))
    ? STATUS.NEEDS_RECONNECT
    : STATUS.DOWN;
}

function aggregate(results) {
  const counts = {};
  for (const result of results) {
    const key = `${result.platform}:${result.status}`;
    counts[key] = (counts[key] || 0) + 1;
  }
  return Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)).map(([key, count]) => {
    const [platform, status] = key.split(":");
    return { platform, status, count };
  });
}

/** Scheduled read-only marketplace probes; only rotates expiring OAuth tokens. */
async function runScheduledLaunchMonitor({
  env = process.env,
  restImpl = rest,
  saveHealth = upsertHealth,
  saveMonitorRun = async (row, databaseEnv) => rest(databaseEnv, "POST", "/connection_monitor_runs", row, { Prefer: "return=minimal" }),
  ebay = new EbayConnector(),
  etsy = new EtsyConnector(),
  pinterestApi = pinterest,
  whatnot = new WhatnotConnector(),
  now = Date.now(),
} = {}) {
  const saveRun = async (status, checked, warningCount) => {
    try { await saveMonitorRun({ status, checked, warnings: warningCount, finished_at: new Date(now).toISOString() }, env); }
    catch { /* A missing/new heartbeat table never exposes database errors to the cron response. */ }
  };
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY || !env.SECRET_KEY) {
    await saveRun("failed", 0, 0);
    return { ok: false, checked: 0, warnings: [], error: "monitor_configuration_missing" };
  }
  const results = [];
  try {
    const connections = await restImpl(env, "GET", "/tenant_marketplace_connections?select=tenant_id,marketplace&marketplace=in.(ebay,etsy,whatnot)&limit=5000");
    for (const connection of connections || []) {
      const platform = String(connection.marketplace || "").toLowerCase();
      if (!connection.tenant_id || !["ebay", "etsy", "whatnot"].includes(platform)) continue;
      let status; let code = null;
      try {
        const connector = platform === "ebay" ? ebay : platform === "etsy" ? etsy : whatnot;
        const probe = await connector.testTenantConnection(connection.tenant_id);
        status = probe.status === "connected" ? STATUS.OK : failureStatus(probe.detail);
        if (status !== STATUS.OK) code = status === STATUS.NEEDS_RECONNECT ? "credential_refused" : "provider_unavailable";
      } catch (error) {
        status = failureStatus(error?.message);
        code = status === STATUS.NEEDS_RECONNECT ? "credential_refused" : "provider_unavailable";
      }
      await saveHealth({ tenantId: connection.tenant_id, platform, status, reasonCode: code, checkedAt: new Date(now).toISOString() }, env);
      results.push({ platform, status });
    }

    const pinterestRows = await restImpl(env, "GET", "/pinterest_connections?select=tenant_id&limit=5000");
    for (const connection of pinterestRows || []) {
      if (!connection.tenant_id) continue;
      let status = STATUS.OK; let code = null;
      try {
        const credentials = await pinterestApi.refreshPinterestCredentialsIfNeeded(connection.tenant_id, { env, now });
        if (!credentials) status = STATUS.NOT_CONNECTED;
        else {
          const refreshExpiry = Number(credentials.refreshTokenExpiresAt || 0);
          if (refreshExpiry && refreshExpiry <= now + 7 * 86400000) {
            status = STATUS.NEEDS_RECONNECT;
            code = "refresh_token_expiring";
          }
          if (status === STATUS.OK) await pinterestApi.pinterestProfile(credentials.accessToken, pinterestApi.pinterestEnvironment(credentials.apiEnvironment || env.PINTEREST_API_ENV), { scopes: credentials.scopes });
        }
      } catch (error) {
        status = failureStatus(error?.message);
        code = status === STATUS.NEEDS_RECONNECT ? "credential_refused" : "provider_unavailable";
      }
      await saveHealth({ tenantId: connection.tenant_id, platform: "pinterest", status, reasonCode: code, checkedAt: new Date(now).toISOString() }, env);
      results.push({ platform: "pinterest", status });
    }
  } catch {
    const warnings = aggregate(results);
    await saveRun("failed", results.length, warnings.reduce((sum, item) => sum + item.count, 0));
    return { ok: false, checked: results.length, warnings, error: "connection_inventory_unavailable" };
  }
  const warnings = aggregate(results.filter((item) => item.status === STATUS.NEEDS_RECONNECT || item.status === STATUS.DOWN));
  await saveRun("ok", results.length, warnings.reduce((sum, item) => sum + item.count, 0));
  return { ok: true, checked: results.length, warnings, healthy: results.filter((item) => item.status === STATUS.OK).length };
}

module.exports = { failureStatus, aggregate, runScheduledLaunchMonitor };

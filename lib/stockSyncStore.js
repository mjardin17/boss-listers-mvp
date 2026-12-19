// lib/stockSyncStore.js
// Persistence for the scheduled stock sync. Server side only (service role).
// Routes and the scheduler never query these tables directly; they go through
// this file (repository rule in ARCHITECTURE_RULES.md).
//
// Tables:
//   stock_sync_schedule            - one row: enabled, interval_minutes (migration 202612180001)
//   tenant_settings                - auto_sync_enabled, the customer's switch (202612170001)
//   tenant_marketplace_connections - one row per connected site; disconnecting deletes it
//   sync_logs                      - one row per sync run, tenant-scoped (0014 + 202612180001)

const { rest } = require("./supabaseRest");

const SYNC_MARKETPLACES = Object.freeze(["ebay", "shopify", "whatnot"]);

function enc(value) {
  return encodeURIComponent(String(value));
}

function connectionEnvironment(marketplace, env) {
  if (marketplace === "ebay") return env.EBAY_ENVIRONMENT === "sandbox" ? "sandbox" : "production";
  return "production";
}

/** The one schedule row, or null if the migration has not been applied. */
async function getSchedule(env) {
  const rows = await rest(env, "GET", "/stock_sync_schedule?select=enabled,interval_minutes&id=eq.true&limit=1");
  const row = rows && rows[0];
  return row ? { enabled: row.enabled === true, intervalMinutes: row.interval_minutes } : null;
}

/** Tenant ids whose customer switched automatic stock sync on. */
async function listAutoSyncTenantIds(env) {
  const rows = await rest(env, "GET", "/tenant_settings?select=tenant_id&auto_sync_enabled=eq.true");
  return (rows || []).map((r) => r.tenant_id);
}

async function getAutoSyncEnabled(env, tenantId) {
  const rows = await rest(env, "GET", `/tenant_settings?select=auto_sync_enabled&tenant_id=eq.${enc(tenantId)}&limit=1`);
  return Boolean(rows && rows[0] && rows[0].auto_sync_enabled);
}

/**
 * Connected sync-capable sites, as [{tenantId, marketplace}]. A site counts
 * only when its connection row exists for the environment the app uses.
 * Pass tenantId to limit the read to one tenant.
 */
async function listSyncConnections(env, tenantId = null) {
  const scope = tenantId ? `&tenant_id=eq.${enc(tenantId)}` : "";
  const rows = await rest(
    env,
    "GET",
    `/tenant_marketplace_connections?select=tenant_id,marketplace,environment&marketplace=in.(${SYNC_MARKETPLACES.join(",")})${scope}`,
  );
  return (rows || [])
    .filter((r) => r.environment === connectionEnvironment(r.marketplace, env))
    .map((r) => ({ tenantId: r.tenant_id, marketplace: r.marketplace }));
}

/** Recent sync runs for one tenant, newest first. Failed runs count as attempts. */
async function listRecentRuns(env, tenantId, limit = 100) {
  const rows = await rest(
    env,
    "GET",
    `/sync_logs?select=marketplace,started_at,status,trigger_source&tenant_id=eq.${enc(tenantId)}&order=started_at.desc&limit=${Number(limit) || 100}`,
  );
  return (rows || []).map((r) => ({
    marketplace: r.marketplace || "ebay", // rows from before this migration were all eBay runs
    startedAt: r.started_at,
    status: r.status,
    trigger: r.trigger_source || "manual",
  }));
}

const defaultStore = Object.freeze({
  getSchedule,
  listAutoSyncTenantIds,
  getAutoSyncEnabled,
  listSyncConnections,
  listRecentRuns,
});

module.exports = { defaultStore, SYNC_MARKETPLACES, connectionEnvironment };

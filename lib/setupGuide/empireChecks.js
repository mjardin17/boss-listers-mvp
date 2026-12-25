const fs = require("node:fs");
const path = require("node:path");
const { rest } = require("../supabaseRest");
const pinterest = require("../pinterestTenant");

const STOCK_SCHEDULE_MIGRATION = "202612180001";
const EMPIRE_ROUTES_MIGRATION = "202612250001";
const CONNECTION_MONITOR_MIGRATION = "202612250001";
const MONITOR_MAX_AGE_MS = 6 * 60 * 60 * 1000;

function migrationScheduleFromRepo(readFile = (file) => fs.readFileSync(file, "utf8")) {
  try {
    const yaml = readFile(path.join(process.cwd(), "render.yaml"));
    const match = yaml.match(/name:\s*boss-listers-launch-check[\s\S]{0,220}?schedule:\s*["']([^"']+)["']/);
    return match?.[1] === "0 */6 * * *";
  } catch { return false; }
}

async function probePinterest(session, env, fetchImpl = fetch, pinterestApi = pinterest) {
  try {
    const stored = await pinterestApi.getPinterestCredentials(session.tenantId, env);
    if (!stored) return { status: "not_connected" };
    const credentials = await pinterestApi.refreshPinterestCredentialsIfNeeded(session.tenantId, { env, fetchImpl });
    if (!credentials?.accessToken) return { status: "error" };
    await pinterestApi.pinterestProfile(credentials.accessToken, pinterestApi.pinterestEnvironment(credentials.apiEnvironment || env.PINTEREST_API_ENV), { fetchImpl, scopes: credentials.scopes });
    return { status: "connected" };
  } catch { return { status: "error" }; }
}

async function tableCheck(env, table, query = "select=version&limit=1", restImpl = rest) {
  try {
    const rows = await restImpl(env, "GET", `/${table}?${query}`);
    return { known: true, applied: Array.isArray(rows) && rows.length > 0 };
  } catch { return { known: false, applied: false }; }
}

async function relationCheck(env, table, query, restImpl = rest) {
  try {
    await restImpl(env, "GET", `/${table}?${query}`);
    return { known: true, applied: true };
  } catch { return { known: false, applied: false }; }
}

async function readEmpireSetupChecks(session, sites, { env = process.env, fetchImpl = fetch, restImpl = rest, pinterestApi = pinterest, now = Date.now(), scheduleConfigured = migrationScheduleFromRepo() } = {}) {
  const whatnotSite = (sites || []).find((site) => site.id === "whatnot");
  const pinterestResult = await probePinterest(session, env, fetchImpl, pinterestApi);
  const [routeMigration, stockScheduleMigration, monitorMigration, monitorRuns] = await Promise.all([
    tableCheck(env, "empire_route_migrations", `version=eq.${EMPIRE_ROUTES_MIGRATION}&select=version&limit=1`, restImpl),
    tableCheck(env, "stock_sync_schedule", "select=id&limit=1", restImpl),
    relationCheck(env, "connection_monitor_runs", "select=id&limit=1", restImpl),
    (async () => {
      try { return await restImpl(env, "GET", "/connection_monitor_runs?select=finished_at,status,checked,warnings&order=finished_at.desc&limit=1"); }
      catch { return null; }
    })(),
  ]);
  const lastRun = Array.isArray(monitorRuns) ? monitorRuns[0] : null;
  const runAt = Date.parse(lastRun?.finished_at || "");
  const runAge = Number.isFinite(runAt) ? now - runAt : null;
  const monitorRecent = runAge !== null && runAge >= -60_000 && runAge <= MONITOR_MAX_AGE_MS;
  const monitorConfigured = Boolean(env.LAUNCH_CHECK_BASE_URL && env.LAUNCH_CHECK_CRON_SECRET && env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY);
  const healthyRun = lastRun?.status === "ok";
  const sharedKeySet = Boolean(String(env.EMPIRE_SHARED_KEY || "").trim());
  const editKeySet = Boolean(String(env.EMPIRE_EDIT_KEY || "").trim());
  const buddyKeySet = Boolean(String(env.EMPIRE_BOSSLISTERS_BUDDY_KEY || "").trim());
  return {
    whatnot: { status: whatnotSite?.status || "unknown" },
    pinterest: pinterestResult,
    empire: {
      keys: { shared: sharedKeySet, edit: editKeySet, buddy: buddyKeySet },
      migration202612180001: stockScheduleMigration,
      empireRoutesMigration: routeMigration,
    },
    connectionMonitor: {
      scheduleConfigured: Boolean(scheduleConfigured),
      configured: monitorConfigured,
      migration: monitorMigration,
      recent: monitorRecent,
      status: lastRun?.status || "unknown",
      lastCheckedAt: Number.isFinite(runAt) ? new Date(runAt).toISOString() : null,
      checked: Number(lastRun?.checked) || 0,
      warnings: Number(lastRun?.warnings) || 0,
      healthy: monitorRecent && healthyRun && Number(lastRun?.warnings || 0) === 0,
    },
  };
}

module.exports = {
  STOCK_SCHEDULE_MIGRATION,
  EMPIRE_ROUTES_MIGRATION,
  CONNECTION_MONITOR_MIGRATION,
  MONITOR_MAX_AGE_MS,
  migrationScheduleFromRepo,
  probePinterest,
  tableCheck,
  relationCheck,
  readEmpireSetupChecks,
};

const test = require("node:test");
const assert = require("node:assert/strict");
const launch = require("./launch-check");
const { runScheduledLaunchMonitor } = require("../lib/launchMonitor");

const migration = (filename) => ({ filename, version: launch.versionOf(filename) });

test("launch env report names absent values but never returns credential values", () => {
  const env = { SUPABASE_URL: "https://db.example.test", SUPABASE_SERVICE_ROLE_KEY: "secret-value" };
  const supabase = launch.ENV_REQUIREMENTS.find((item) => item.feature === "Supabase");
  const missing = launch.missingVars(env, supabase.vars);
  assert.ok(missing.includes("SECRET_KEY"));
  assert.ok(missing.includes("SUPABASE_ANON_KEY"));
  assert.equal(JSON.stringify(missing).includes("secret-value"), false);
});

test("migration planner conservatively marks unknown migrations and defers stock scheduler until routes are live", () => {
  const files = [
    migration("202612170001_before.sql"),
    migration("202612180001_stock_sync_schedule.sql"),
    migration("202612230001_after.sql"),
  ];
  const unknown = launch.migrationPlan(files, null);
  assert.equal(unknown.statusKnown, false);
  assert.deepEqual(unknown.beforeSchedule.map((item) => item.version), ["202612170001"]);
  assert.equal(unknown.stockSchedule.version, "202612180001");
  assert.deepEqual(unknown.afterSchedule.map((item) => item.version), ["202612230001"]);
  const applied = launch.parseAppliedMigrations("202612170001,202612180001_stock_sync_schedule.sql");
  const pending = launch.migrationPlan(files, applied);
  assert.deepEqual(pending.pending.map((item) => item.version), ["202612230001"]);
});

test("launch checks protect the stock-sync schedule secret and handle confirmed schedule state", () => {
  assert.equal(launch.scheduleStatus({ STOCK_SYNC_SCHEDULE_ENABLED: "true" }, true, true), true);
  assert.equal(launch.scheduleStatus({ STOCK_SYNC_SCHEDULE_ENABLED: "false" }, true, true), false);
  assert.equal(launch.scheduleStatus({}, true, false), false);
  assert.equal(launch.scheduleStatus({}, false, true), null);
});

test("scheduled trigger calls only the fixed monitor URL and sends secret in an auth header", async () => {
  let captured;
  const result = await launch.runScheduledTrigger({ env: { LAUNCH_CHECK_BASE_URL: "https://app.example.test/path", LAUNCH_CHECK_CRON_SECRET: "never-print-this" }, fetchImpl: async (url, options) => {
    captured = { url: String(url), options };
    return new Response(JSON.stringify({ ok: true, checked: 3, warnings: [{ platform: "etsy", status: "down", count: 1 }] }), { status: 200 });
  } });
  assert.equal(result.ok, true);
  assert.equal(result.checked, 3);
  assert.equal(captured.url, "https://app.example.test/api/cron/launch-check");
  assert.equal(captured.options.headers["x-cron-secret"], "never-print-this");
  assert.equal(JSON.stringify(result).includes("never-print-this"), false);
});

test("scheduled connection monitor detects broken/expiring accounts without returning tenant IDs or credentials", async () => {
  const saved = [];
  const monitorRuns = [];
  const monitorNow = Date.parse("2026-12-18T12:00:00.000Z");
  const report = await runScheduledLaunchMonitor({
    env: { SUPABASE_URL: "https://db.example.test", SUPABASE_SERVICE_ROLE_KEY: "db-secret", SECRET_KEY: "crypto-secret", PINTEREST_API_ENV: "standard" },
    restImpl: async (_env, method, route) => {
      assert.equal(method, "GET");
      if (route.includes("tenant_marketplace_connections")) return [
        { tenant_id: "tenant-private", marketplace: "ebay" },
        { tenant_id: "tenant-private", marketplace: "etsy" },
      ];
      if (route.includes("pinterest_connections")) return [{ tenant_id: "tenant-private" }];
      throw new Error("unexpected route");
    },
    saveHealth: async (record) => saved.push(record),
    saveMonitorRun: async (record) => monitorRuns.push(record),

    ebay: { testTenantConnection: async () => ({ status: "configuration_required", detail: "refresh token expired; reconnect" }) },
    etsy: { testTenantConnection: async () => ({ status: "configuration_required", detail: "Etsy did not respond" }) },
    pinterestApi: {
      refreshPinterestCredentialsIfNeeded: async () => ({ accessToken: "access-secret", refreshTokenExpiresAt: Date.now() + 1000 }),
      pinterestProfile: async () => { throw new Error("must not call profile while refresh token is expiring"); },
      pinterestEnvironment: () => ({ mode: "standard" }),
    },
    now: monitorNow,
  });
  assert.equal(report.ok, true);
  assert.equal(report.checked, 3);
  assert.deepEqual(report.warnings, [
    { platform: "ebay", status: "needs_reconnect", count: 1 },
    { platform: "etsy", status: "down", count: 1 },
    { platform: "pinterest", status: "needs_reconnect", count: 1 },
  ]);
  assert.equal(saved.some((item) => item.tenantId === "tenant-private"), true);
  assert.equal(monitorRuns.length, 1);
  assert.deepEqual(monitorRuns[0], { status: "ok", checked: 3, warnings: 3, finished_at: new Date(monitorNow).toISOString() });
  assert.equal(JSON.stringify(monitorRuns).includes("tenant-private"), false);
  const safeReport = JSON.stringify(report);
  assert.equal(safeReport.includes("tenant-private"), false);
  assert.equal(safeReport.includes("db-secret"), false);
  assert.equal(safeReport.includes("access-secret"), false);
});

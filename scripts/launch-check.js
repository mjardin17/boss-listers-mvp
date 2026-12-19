#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { loadEnvConfig } = require("@next/env");

const ROOT = path.join(__dirname, "..");
const STOCK_SCHEDULE_VERSION = "202612180001";
const ENV_REQUIREMENTS = [
  { feature: "Supabase", vars: ["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_ANON_KEY", "NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_ANON_KEY", "PLATFORM_OWNER_TENANT_ID", "SECRET_KEY"] },
  { feature: "Stripe billing", vars: ["STRIPE_API_KEY", "STRIPE_WEBHOOK_SECRET"] },
  { feature: "Outpost Stripe order hook", vars: ["OUTPOST_STRIPE_WEBHOOK_SECRET", "STORE_RETURN_API_KEY", "STORE_RETURN_HASH_SECRET"] },
  { feature: "SMTP email", vars: ["SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASS", "SMTP_FROM"] },
  { feature: "Pinterest", vars: ["PINTEREST_APP_ID", "PINTEREST_APP_SECRET", "PINTEREST_API_ENV", "APP_URL"] },
  { feature: "eBay", vars: ["EBAY_CLIENT_ID", "EBAY_CLIENT_SECRET", "EBAY_RUNAME", "NEXT_PUBLIC_EBAY_CLIENT_ID", "NEXT_PUBLIC_EBAY_RUNAME", "EBAY_ENVIRONMENT"] },
  { feature: "Etsy", vars: ["ETSY_KEYSTRING", "ETSY_SHARED_SECRET", "ETSY_REDIRECT_URI", "NEXT_PUBLIC_ETSY_KEYSTRING", "NEXT_PUBLIC_ETSY_REDIRECT_URI"] },
  { feature: "Cron jobs", vars: ["STOCK_SYNC_CRON_SECRET", "POST_CHECK_CRON_SECRET", "STORE_RETURN_CRON_SECRET", "LAUNCH_CHECK_CRON_SECRET"] },
];

function missingVars(env, vars) { return vars.filter((name) => !String(env[name] || "").trim()); }
function versionOf(filename) { return filename.match(/^(\d+)_/)?.[1] || filename.replace(/\.sql$/, ""); }
function parseAppliedMigrations(value) {
  if (Array.isArray(value)) return new Set(value.map((item) => versionOf(String(item).trim())));
  return new Set(String(value || "").split(/[\s,;]+/).filter(Boolean).map(versionOf));
}

function readAppliedWithPsql(env) {
  if (!env.SUPABASE_DB_URL) return null;
  try {
    const output = execFileSync("psql", ["-X", "-A", "-t", "-c", "SELECT version FROM supabase_migrations.schema_migrations ORDER BY version"], {
      env: { ...process.env, ...env, PGDATABASE: env.SUPABASE_DB_URL },
      encoding: "utf8", timeout: 12_000, stdio: ["ignore", "pipe", "ignore"],
    });
    return parseAppliedMigrations(output);
  } catch {
    return null;
  }
}

function loadMigrations(dir = path.join(ROOT, "supabase", "migrations")) {
  return fs.readdirSync(dir).filter((name) => name.endsWith(".sql")).sort().map((filename) => ({ filename, version: versionOf(filename) }));
}

function migrationPlan(migrations, appliedSet) {
  const pending = migrations.filter((migration) => !appliedSet || !appliedSet.has(migration.version));
  return {
    statusKnown: Boolean(appliedSet),
    pending,
    beforeSchedule: pending.filter((migration) => migration.version < STOCK_SCHEDULE_VERSION),
    stockSchedule: pending.find((migration) => migration.version === STOCK_SCHEDULE_VERSION) || null,
    afterSchedule: pending.filter((migration) => migration.version > STOCK_SCHEDULE_VERSION),
  };
}

async function getConnectedCounts(env, fetchImpl = fetch) {
  const counts = { ebay: 0, etsy: 0, pinterest: 0, whatnot: 0 };
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) return { available: false, counts };
  try {
    const base = new URL(env.SUPABASE_URL);
    const headers = { apikey: env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`, Accept: "application/json" };
    const marketplaceUrl = new URL("/rest/v1/tenant_marketplace_connections?select=marketplace&marketplace=in.(ebay,etsy,whatnot)&limit=5000", base);
    const pinterestUrl = new URL("/rest/v1/pinterest_connections?select=tenant_id&limit=5000", base);
    const [marketplaces, pinterest] = await Promise.all([
      fetchImpl(marketplaceUrl, { headers, signal: AbortSignal.timeout(8000) }),
      fetchImpl(pinterestUrl, { headers, signal: AbortSignal.timeout(8000) }),
    ]);
    if (!marketplaces.ok || !pinterest.ok) return { available: false, counts };
    for (const row of await marketplaces.json()) if (["ebay", "etsy", "whatnot"].includes(row.marketplace)) counts[row.marketplace]++;
    counts.pinterest = (await pinterest.json()).length;
    return { available: true, counts };
  } catch {
    return { available: false, counts };
  }
}

async function routeIsLive(baseUrl, fetchImpl = fetch) {
  if (!baseUrl) return null;
  try {
    const response = await fetchImpl(new URL("/api/cron/stock-sync", baseUrl), { method: "GET", signal: AbortSignal.timeout(7000) });
    return response.status === 405;
  } catch {
    return false;
  }
}

function scheduleStatus(env, migrationKnown, scheduleMigrationApplied) {
  if (env.STOCK_SYNC_SCHEDULE_ENABLED != null && String(env.STOCK_SYNC_SCHEDULE_ENABLED).trim() !== "") {
    return /^(1|true|yes|on)$/i.test(String(env.STOCK_SYNC_SCHEDULE_ENABLED).trim());
  }
  if (env.SUPABASE_DB_URL) {
    try {
      const output = execFileSync("psql", ["-X", "-A", "-t", "-c", "SELECT COALESCE(bool_or(active), false) FROM cron.job WHERE jobname = 'stock-sync-tick'"], {
        env: { ...process.env, ...env, PGDATABASE: env.SUPABASE_DB_URL },
        encoding: "utf8", timeout: 12_000, stdio: ["ignore", "pipe", "ignore"],
      }).trim().toLowerCase();
      if (output === "t" || output === "true") return true;
      if (output === "f" || output === "false") return false;
    } catch { /* status remains unknown; never print connection details */ }
  }
  if (migrationKnown && !scheduleMigrationApplied) return false;
  return null;
}

function printLaunchReport({ env, connections, migrations, routeLive, scheduleEnabled, appliedSource }) {
  console.log("BossListers launch check — values are never displayed; only variable names and status are reported.\n");
  console.log("ENVIRONMENT READINESS");
  for (const group of ENV_REQUIREMENTS) {
    const missing = missingVars(env, group.vars);
    const site = connections?.available && ["eBay", "Etsy", "Pinterest"].includes(group.feature)
      ? ` · connected accounts: ${connections.counts[group.feature.toLowerCase()] ?? 0}`
      : "";
    const status = missing.length ? `MISSING: ${missing.join(", ")}` : "ready";
    console.log(`- ${group.feature}${site}: ${status}`);
  }
  if (connections?.available) console.log(`- Whatnot connected seller accounts: ${connections.counts.whatnot} (personal access tokens are tenant-stored; no environment variable is needed).`);
  else console.log("- Connected-account inventory: not verified (Supabase API unavailable or not configured).");

  console.log("\nSUPABASE MIGRATIONS");
  console.log(`- Applied-state source: ${appliedSource}`);
  if (!migrations.statusKnown) console.log("- Applied status is unverified; treating local migrations as pending until a migration list is supplied or queried.");
  if (!migrations.pending.length) console.log("- No local migrations are pending.");
  else for (const migration of migrations.pending) {
    const status = migrations.statusKnown ? "PENDING" : "UNVERIFIED / ASSUME PENDING";
    const note = migration.version === STOCK_SCHEDULE_VERSION ? " — HOLD until /api/cron/stock-sync is deployed and Vault + app secrets are set" : "";
    console.log(`- ${migration.filename} [${status}]${note}`);
  }
  if (migrations.pending.length) {
    if (migrations.beforeSchedule.length) console.log(`- Safe order 1: apply older migrations first (${migrations.beforeSchedule.length}, ascending by filename).`);
    if (migrations.stockSchedule) console.log(`- Safe order 2: deploy and verify the new sync routes${routeLive === true ? " (stock-sync route is live)" : routeLive === false ? " (stock-sync route is NOT confirmed live)" : " (set APP_URL to check route availability)"}; set STOCK_SYNC_CRON_SECRET and Supabase Vault secrets; then apply ${migrations.stockSchedule.filename}.`);
    if (migrations.afterSchedule.length) console.log(`- Safe order 3: apply later migrations in ascending order (${migrations.afterSchedule.length}).`);
  }

  const scheduleWord = scheduleEnabled === true ? "YES — active pg_cron job found" : scheduleEnabled === false ? "NO — no active job or schedule migration is pending" : "UNKNOWN — provide SUPABASE_DB_URL with psql, or set STOCK_SYNC_SCHEDULE_ENABLED for a confirmed result";
  console.log(`\nSTOCK-SYNC AUTORUN: ${scheduleWord}`);
}

async function runScheduledTrigger({ env = process.env, fetchImpl = fetch } = {}) {
  const base = env.LAUNCH_CHECK_BASE_URL || env.APP_URL || env.NEXT_PUBLIC_BASE_URL;
  const secret = env.LAUNCH_CHECK_CRON_SECRET;
  if (!base || !secret) return { ok: false, error: "scheduled_target_or_secret_missing" };
  let url;
  try { url = new URL("/api/cron/launch-check", base); }
  catch { return { ok: false, error: "scheduled_target_invalid" }; }
  if (url.protocol !== "https:") return { ok: false, error: "scheduled_target_must_be_https" };
  try {
    const response = await fetchImpl(url, { method: "POST", headers: { "x-cron-secret": secret, "Content-Type": "application/json" }, body: "{}", signal: AbortSignal.timeout(30_000) });
    const body = await response.json().catch(() => ({}));
    return { ok: response.ok && body.ok === true, statusCode: response.status, checked: Number(body.checked) || 0, warnings: Array.isArray(body.warnings) ? body.warnings.length : 0 };
  } catch {
    return { ok: false, error: "scheduled_monitor_unreachable" };
  }
}

async function runLaunchCheck({ env = process.env, fetchImpl = fetch, migrations = loadMigrations(), appliedSet = null } = {}) {
  const migrationState = appliedSet || (env.SUPABASE_MIGRATIONS_APPLIED ? parseAppliedMigrations(env.SUPABASE_MIGRATIONS_APPLIED) : readAppliedWithPsql(env));
  const appliedSource = appliedSet || env.SUPABASE_MIGRATIONS_APPLIED ? "SUPABASE_MIGRATIONS_APPLIED" : migrationState ? "Supabase migration history via psql" : "not available";
  const plan = migrationPlan(migrations, migrationState);
  const connections = await getConnectedCounts(env, fetchImpl);
  const live = await routeIsLive(env.APP_URL || env.NEXT_PUBLIC_BASE_URL, fetchImpl);
  const scheduleEnabled = scheduleStatus(env, plan.statusKnown, !plan.pending.some((migration) => migration.version === STOCK_SCHEDULE_VERSION));
  return { env, connections, migrations: plan, routeLive: live, scheduleEnabled, appliedSource };
}

async function main(argv = process.argv.slice(2)) {
  loadEnvConfig(ROOT);
  if (argv.includes("--scheduled")) {
    const result = await runScheduledTrigger();
    if (result.ok) console.log(`Scheduled connection monitor completed: ${result.checked} connection(s), ${result.warnings} warning group(s).`);
    else console.error(`Scheduled connection monitor failed (${result.error || `HTTP ${result.statusCode || "unknown"}`}).`);
    process.exitCode = result.ok ? 0 : 1;
    return;
  }
  const report = await runLaunchCheck();
  printLaunchReport(report);
  const requiredMissing = ENV_REQUIREMENTS.some((group) => missingVars(report.env, group.vars).length > 0);
  const migrationsUnknown = !report.migrations.statusKnown;
  const migrationsPending = report.migrations.pending.length > 0;
  const scheduleNotConfirmed = report.scheduleEnabled !== true;
  process.exitCode = requiredMissing || migrationsUnknown || migrationsPending || scheduleNotConfirmed ? 1 : 0;
}

if (require.main === module) main().catch(() => { console.error("Launch check failed; details were suppressed to avoid exposing environment values."); process.exitCode = 1; });

module.exports = { ENV_REQUIREMENTS, missingVars, versionOf, parseAppliedMigrations, loadMigrations, migrationPlan, getConnectedCounts, routeIsLive, scheduleStatus, runScheduledTrigger, runLaunchCheck, printLaunchReport };

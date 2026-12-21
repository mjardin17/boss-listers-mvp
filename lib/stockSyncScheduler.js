// lib/stockSyncScheduler.js
// Automatic stock sync on a schedule, for every connected site that has a
// stock sync. Used by POST /api/cron/stock-sync, which a pg_cron job calls
// every 5 minutes (supabase/migrations/202612180001_stock_sync_schedule.sql).
//
// What runs, for whom:
//   - the schedule row decides whether syncing runs at all and how often
//     (interval_minutes, 5 to 1440). Nothing about the interval is hard-coded
//     in the dashboard; the dashboard reads it from here.
//   - a tenant is synced only when its customer switched automatic sync on
//     (tenant_settings.auto_sync_enabled), and only for sites that are really
//     connected (a connection row exists) and have a stock sync (eBay, Shopify).
//   - a site is due when its last run (any outcome) is older than the interval.
//   - scheduled runs use NO trial actions and are never paused by the trial.
//     A failed site run is retried up to three times with backoff, then logged
//     (sync_logs, with the attempt number) and shown in the app.
//
// Pure rules live here; persistence goes through lib/stockSyncStore.js and the
// sync engines through lib/inventorySyncService.js. Nothing here touches
// customer data directly.

const crypto = require("crypto");
const { defaultStore, SYNC_MARKETPLACES } = require("./stockSyncStore");
const { runEbayInventorySync, runShopifyInventorySync, runWhatnotInventorySync } = require("./inventorySyncService");
const { SITE_DEFS } = require("./setupGuide/siteProbe");
const { withRetry } = require("./retry");

const DEFAULT_INTERVAL_MINUTES = 15;
const MIN_INTERVAL_MINUTES = 5;
const MAX_INTERVAL_MINUTES = 1440;
// pg_cron ticks every 5 minutes, so a site whose last run was 13 minutes ago
// is treated as due at a 15-minute interval. Keeps cron jitter from skipping a beat.
const TICK_GRACE_MINUTES = 2;

const SITE_LABELS = Object.freeze({ ebay: "eBay", shopify: "Shopify", whatnot: "Whatnot" });

/** Stock sync runners by site. Each takes { tenantId, userId, trigger }. */
const STOCK_SYNC_RUNNERS = Object.freeze({
  ebay: runEbayInventorySync,
  shopify: runShopifyInventorySync,
  whatnot: runWhatnotInventorySync,
});

function clampInterval(raw) {
  const parsed = Number.parseInt(String(raw ?? "").trim(), 10);
  if (!Number.isFinite(parsed)) return DEFAULT_INTERVAL_MINUTES;
  return Math.min(MAX_INTERVAL_MINUTES, Math.max(MIN_INTERVAL_MINUTES, parsed));
}

/** True when a site should run now. No previous run means it is due. */
function isDue(lastStartedAt, intervalMinutes, nowMs) {
  if (!lastStartedAt) return true;
  const last = Date.parse(lastStartedAt);
  if (!Number.isFinite(last)) return true;
  const waitMs = (clampInterval(intervalMinutes) - TICK_GRACE_MINUTES) * 60_000;
  return nowMs - last >= waitMs;
}

/** Newest run for one site, from a newest-first list. */
function latestRun(runs, marketplace) {
  return (runs || []).find((r) => r.marketplace === marketplace) || null;
}

/** Constant-time check of the cron shared secret. Missing secret never passes. */
function isValidCronSecret(provided, expected) {
  if (!expected || typeof provided !== "string" || provided.length === 0) return false;
  const a = crypto.createHash("sha256").update(provided).digest();
  const b = crypto.createHash("sha256").update(String(expected)).digest();
  return crypto.timingSafeEqual(a, b);
}

function resolveDeps(deps = {}) {
  return {
    env: deps.env || process.env,
    store: deps.store || defaultStore,
    runners: deps.runners || STOCK_SYNC_RUNNERS,
    runFollowers: deps.runFollowers || null,
    trialStatusFor: deps.trialStatusFor || defaultTrialStatusFor,
    now: deps.now || (() => new Date()),
    sleep: deps.sleep,
  };
}

// Used only to DISPLAY trial status in getScheduleStatus. Scheduled runs never
// call this: they use no trial actions and are never paused by the trial.
async function defaultTrialStatusFor(tenantId) {
  // Lazy require: the trial store reads the database only when called.
  const { getTrialStatus } = require("./trial/trialGate");
  return getTrialStatus({ tenantId, userId: null });
}

/**
 * One scheduled pass over every tenant with automatic sync on. Returns counts
 * only, so the cron caller never sees tenant ids or error text. Failures are
 * already recorded in sync_logs by the sync engines.
 */
async function runDueStockSyncs(deps = {}) {
  const { env, store, runners, runFollowers, now, sleep } = resolveDeps(deps);
  const schedule = await store.getSchedule(env);
  if (!schedule) return { ok: true, skipped: "schedule_unavailable", checked: 0, synced: 0, failed: 0, notDue: 0, retried: 0 };
  if (!schedule.enabled) return { ok: true, skipped: "schedule_off", checked: 0, synced: 0, failed: 0, notDue: 0, retried: 0 };

  const intervalMinutes = clampInterval(schedule.intervalMinutes);
  const tenantIds = await store.listAutoSyncTenantIds(env);
  const connections = await store.listSyncConnections(env);
  const sitesByTenant = new Map();
  for (const c of connections) {
    if (!SYNC_MARKETPLACES.includes(c.marketplace) || !runners[c.marketplace]) continue;
    // The tenant Whatnot engine overlaps the Windows 15-minute stock pass.
    // It stays dormant unless an operator explicitly opts into this runner.
    if (c.marketplace === "whatnot" && env.WHATNOT_TENANT_INVENTORY_SYNC_ENABLED !== "true") continue;
    if (!sitesByTenant.has(c.tenantId)) sitesByTenant.set(c.tenantId, []);
    sitesByTenant.get(c.tenantId).push(c.marketplace);
  }

  const totals = { ok: true, skipped: null, checked: 0, synced: 0, failed: 0, notDue: 0, retried: 0, followerPasses: 0 };
  const nowMs = now().getTime();

  for (const tenantId of tenantIds) {
    // Import eBay/Shopify first, then apply Whatnot sales and push the final
    // local quantity to all supported channels in the same scheduled pass.
    const stockSyncOrder = { ebay: 0, shopify: 1, whatnot: 2 };
    const sites = (sitesByTenant.get(tenantId) || []).sort((a, b) => stockSyncOrder[a] - stockSyncOrder[b]);
    if (sites.length === 0) {
      if (runFollowers) {
        try { await runFollowers(tenantId); totals.followerPasses += 1; }
        catch (err) { console.error("[item-follower] stock-sync pass failed:", err.message); }
      }
      continue;
    }
    const runs = await store.listRecentRuns(env, tenantId);

    for (const marketplace of sites) {
      totals.checked += 1;
      const last = latestRun(runs, marketplace);
      if (!isDue(last && last.startedAt, intervalMinutes, nowMs)) {
        totals.notDue += 1;
        continue;
      }
      // No trial check here: scheduled runs are never charged and never paused.
      try {
        await withRetry(
          (attempt) => runners[marketplace]({ tenantId, userId: null, trigger: "scheduled", attempt }),
          {
            sleep,
            onRetry: (attempt, err, delayMs) => {
              totals.retried += 1;
              console.warn(`[stock-sync] ${marketplace} try ${attempt} failed (${err.statusCode || "no status"}); retrying in ${delayMs} ms`);
            },
          }
        );
        totals.synced += 1;
      } catch (err) {
        // Every failed try is already in sync_logs with its attempt number.
        // Log the message only, never the request or any token.
        console.error(`[stock-sync] ${marketplace} run failed after retries:`, err.message);
        totals.failed += 1;
      }
    }
    if (runFollowers) {
      try { await runFollowers(tenantId); totals.followerPasses += 1; }
      catch (err) { console.error("[item-follower] stock-sync pass failed:", err.message); }
    }
  }
  return totals;
}

/**
 * What the dashboard shows about automatic sync for one tenant. Every value
 * comes from stored settings or real run history.
 */
async function getScheduleStatus(tenantId, deps = {}) {
  const { env, store, trialStatusFor, now } = resolveDeps(deps);
  const schedule = await store.getSchedule(env);
  const nowIso = now().toISOString();
  const connections = await store.listSyncConnections(env, tenantId);
  const runs = await store.listRecentRuns(env, tenantId);
  const autoSync = await store.getAutoSyncEnabled(env, tenantId);
  const trial = await trialStatusFor(tenantId);
  const intervalMinutes = schedule ? clampInterval(schedule.intervalMinutes) : null;

  const sites = SYNC_MARKETPLACES.map((marketplace) => {
    const last = latestRun(runs, marketplace);
    return {
      id: marketplace,
      label: SITE_LABELS[marketplace] || marketplace,
      supported: true,
      connected: connections.some((c) => c.marketplace === marketplace),
      lastRunAt: last ? last.startedAt : null,
      lastStatus: last ? last.status : null,
      lastTrigger: last ? last.trigger : null,
    };
  });
  const notSupported = SITE_DEFS.filter((s) => !s.syncCapable).map((s) => s.label);
  const connectedSites = sites.filter((s) => s.connected);

  let state;
  if (!schedule) state = "schedule_unavailable";
  else if (!schedule.enabled) state = "schedule_off";
  else if (!autoSync) state = "auto_sync_off";
  else if (connectedSites.length === 0) state = "no_site";
  else state = "active";

  let nextRunAt = null;
  if (state === "active") {
    const candidates = connectedSites.map((s) => {
      if (!s.lastRunAt) return msOf(now);
      return Date.parse(s.lastRunAt) + (intervalMinutes - TICK_GRACE_MINUTES) * 60_000;
    });
    const earliest = Math.min(...candidates);
    nextRunAt = new Date(Math.max(earliest, msOf(now))).toISOString();
  }

  return {
    state,
    enabled: Boolean(schedule && schedule.enabled),
    intervalMinutes,
    autoSync,
    trial: { metered: Boolean(trial && trial.metered), exhausted: Boolean(trial && trial.exhausted) },
    nextRunAt,
    sites,
    notSupported,
    checkedAt: nowIso,
  };
}

function msOf(now) {
  return now().getTime();
}

/**
 * Plain-words headline and note for the dashboard. Times are added by the
 * screen, which formats them for the customer's locale.
 */
function describeSchedule(status) {
  const extra = status.notSupported && status.notSupported.length
    ? ` Sites without stock sync yet: ${status.notSupported.join(", ")}.`
    : "";
  switch (status.state) {
    case "schedule_unavailable":
      return { headline: "The sync schedule is not set up on this server yet.", note: "The owner needs to apply the stock sync migration. Sync now still works." };
    case "schedule_off":
      return { headline: "Automatic sync is turned off on this server.", note: `Sync now still works.${extra}` };
    case "auto_sync_off":
      return { headline: "Automatic stock sync is off for your account.", note: `Turn it on in the Setup Guide. Sync now still works.${extra}` };
    case "no_site":
      return { headline: "Automatic sync is on, but no sync-capable site is connected.", note: `Connect eBay, Shopify, or Whatnot on Connected accounts.${extra}` };
    default:
      return {
        headline: `Automatic sync runs every ${status.intervalMinutes} minutes for your connected sites.`,
        note: extra.trim(),
      };
  }
}

module.exports = {
  DEFAULT_INTERVAL_MINUTES,
  MIN_INTERVAL_MINUTES,
  MAX_INTERVAL_MINUTES,
  TICK_GRACE_MINUTES,
  STOCK_SYNC_RUNNERS,
  clampInterval,
  isDue,
  latestRun,
  isValidCronSecret,
  runDueStockSyncs,
  getScheduleStatus,
  describeSchedule,
};

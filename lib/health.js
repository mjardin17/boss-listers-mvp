// lib/health.js
// Builds the /api/health report. Pure apart from the injected database probe and
// health loader, so tests run without a network.
//
// Liveness is kept as the original Render probe defined it: `ok` is true when
// the data directory is writable, and the route answers 503 only then. A
// database or store outage does NOT fail `ok`, because Render restarts the
// service on a failed probe and a restart cannot fix a database outage.
//
// What it reports:
//   ok         app liveness: the data directory is writable (original meaning)
//   timestamp  when the report was built (original key)
//   app        { status: ok | down }
//   database   the database answers a tiny read (ok / down)
//   stores     each store connection (including Pinterest): ok, needs_reconnect, down, not_connected,
//              or unknown (not checked yet). Only with a signed-in session,
//              because connection status belongs to a tenant.
//
// What it never reports: environment values, tokens, keys, upstream error
// bodies, or tenant ids. Every detail string is a fixed sentence written here.

const { STATUS, STORE_LABELS, sharedTenantId, SHARED_PLATFORMS } = require("./channels/connectionHealth");

const DB_TIMEOUT_MS = 3_000;
const DB_CACHE_MS = 30_000;
let dbCache = null;

const DETAIL = Object.freeze({
  [STATUS.OK]: "Connected and working.",
  [STATUS.NEEDS_RECONNECT]: "Needs reconnect. Use the banner to sign in to this store again.",
  [STATUS.DOWN]: "Not responding right now. Boss Listers retries automatically.",
  [STATUS.NOT_CONNECTED]: "Not connected yet.",
  [STATUS.UNKNOWN]: "Not checked yet.",
});

function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error("timeout")), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** Original liveness check, unchanged in meaning: the data directory is writable. */
async function defaultCheckDataDir(dataDir) {
  const fs = require("fs-extra");
  try {
    await fs.access(dataDir, fs.constants.W_OK);
  } catch {
    await fs.ensureDir(dataDir); // throws when it cannot be created
  }
}

async function probeApp({ env, checkDataDir = defaultCheckDataDir }) {
  try {
    await checkDataDir(env.DATA_DIR || "data");
    return { status: "ok", detail: "Boss Listers is running." };
  } catch {
    return { status: "down", detail: "Data directory is not writable." };
  }
}

/** Database check: one tiny read, cached briefly. Never returns the error text. */
async function probeDatabase({ env, rest, now = Date.now }) {
  if (dbCache && now() - dbCache.at < DB_CACHE_MS) return dbCache.value;
  let value;
  try {
    await withTimeout(rest(env, "GET", "/tenants?select=id&limit=1"), DB_TIMEOUT_MS);
    value = { status: "ok", detail: "Database is answering." };
  } catch {
    value = { status: "down", detail: "Database did not answer. It is not configured or is unreachable." };
  }
  dbCache = { at: now(), value };
  return value;
}

/** Turns stored rows into one entry per store, in a fixed order. */
function storeEntries(rowsByTenant, env, session) {
  const ownerRows = rowsByTenant.owner || [];
  const ownRows = rowsByTenant.own || [];
  return Object.keys(STORE_LABELS).map((platform) => {
    const isShared = SHARED_PLATFORMS.includes(platform);
    const rows = isShared ? ownerRows : ownRows;
    const row = rows.find((r) => r.platform === platform);
    const status = row && Object.values(STATUS).includes(row.status) ? row.status : STATUS.UNKNOWN;
    return {
      platform,
      label: STORE_LABELS[platform],
      status,
      checkedAt: row ? row.checked_at || row.checkedAt || null : null,
      detail: DETAIL[status],
      shared: isShared,
    };
  });
}

/**
 * @param {object} args
 * @param {object} args.env        process.env (read-only here)
 * @param {object|null} args.session   signed-in session, or null
 * @param {Function} args.rest     REST wrapper (lib/supabaseRest)
 * @param {Function} args.listHealth   (tenantId, env) => rows
 */
async function buildHealthReport({ env, session, rest, listHealth, now = Date.now, checkDataDir }) {
  const app = await probeApp({ env, checkDataDir });
  const database = await probeDatabase({ env, rest, now });
  const report = {
    ok: app.status === "ok",
    timestamp: new Date(now()).toISOString(),
    app,
    database,
  };
  if (!report.ok) report.error = "Data directory not writable";
  if (!session) {
    report.storesRequireSignIn = true;
    return report;
  }
  const ownId = session.tenantId;
  const ownerId = sharedTenantId(env);
  const own = ownId ? await listHealth(ownId, env).catch(() => []) : [];
  const owner = ownerId ? await listHealth(ownerId, env).catch(() => []) : [];
  report.stores = storeEntries({ own, owner }, env, session);
  return report;
}

function resetHealthCacheForTests() {
  dbCache = null;
}

module.exports = { buildHealthReport, probeApp, probeDatabase, storeEntries, DETAIL, resetHealthCacheForTests };

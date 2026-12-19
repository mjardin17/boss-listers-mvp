// lib/channels/connectionHealth.js
// Keeps each store connection healthy without the customer's help.
//
// Tenant tokens (eBay, Etsy, Amazon, TikTok Shop): every token load goes
// through guardToken(). The connector's own refresh runs when the cached access
// token is near expiry; a refresh the store rejects marks the store
// needs_reconnect; a store that cannot be reached marks it down. Either way the
// customer sees it on the next health check.
//
// Shared owner tokens (Facebook Page, Instagram, Bonanza): these are server
// environment values, not per-customer logins. They cannot be renewed from here
// (a new login is needed), so envGate() checks them and reports the result.
//
// Nothing here logs or returns a token. Stored status holds a status word and a
// short code only.

const { inspectMetaToken } = require("../metaTokenHealth");

const STATUS = Object.freeze({
  OK: "ok",
  NEEDS_RECONNECT: "needs_reconnect",
  DOWN: "down",
  NOT_CONNECTED: "not_connected",
  UNKNOWN: "unknown",
});

const STORE_LABELS = Object.freeze({
  ebay: "eBay",
  etsy: "Etsy",
  amazon: "Amazon",
  tiktok: "TikTok Shop",
  facebook: "Facebook (Page)",
  instagram: "Instagram",
  bonanza: "Bonanza",
  pinterest: "Pinterest",
  whatnot: "Whatnot",
});

const TENANT_PLATFORMS = Object.freeze(["ebay", "etsy", "amazon", "tiktok", "pinterest", "whatnot"]);
const SHARED_PLATFORMS = Object.freeze(["facebook", "instagram", "bonanza"]);
const WRITE_EVERY_MS = 30 * 60_000;
const ENV_CHECK_EVERY_MS = 30 * 60_000;
const IG_GRAPH = "https://graph.instagram.com";

// In-process memo so a busy tenant does not write a row on every call.
const lastWritten = new Map();
const envChecks = new Map();

let storeImpl = null;
function activeStore() {
  if (!storeImpl) storeImpl = require("./connectionHealthStore");
  return storeImpl;
}
/** Tests inject an in-memory store. */
function setStoreForTests(s) {
  storeImpl = s;
  lastWritten.clear();
  envChecks.clear();
}

function errorCode(err) {
  const raw = String((err && (err.code || err.connectionState)) || "error");
  return raw.replace(/[^a-z0-9_]/gi, "").slice(0, 40) || "error";
}

/**
 * Maps a failed token load to a status. Only the token step is classified this
 * way, so a 400/401/403 from the store means its login was refused.
 */
function classifyError(err) {
  const code = String((err && err.code) || "");
  if (/_not_connected$/.test(code)) return STATUS.NOT_CONNECTED;
  const status = Number((err && (err.statusCode || err.httpStatus)) || 0);
  const text = `${(err && err.ebayError) || ""} ${(err && err.message) || ""}`;
  if (/invalid_grant|revoked|refresh token (is )?(expired|invalid)/i.test(text)) return STATUS.NEEDS_RECONNECT;
  if (status === 400 || status === 401 || status === 403) return STATUS.NEEDS_RECONNECT;
  return STATUS.DOWN;
}

async function recordHealth({ platform, tenantId, status, code, now }) {
  if (!tenantId) return;
  const key = `${tenantId}|${platform}`;
  const prev = lastWritten.get(key);
  if (prev && prev.status === status && now - prev.at < WRITE_EVERY_MS) return;
  try {
    await activeStore().upsertHealth({
      tenantId,
      platform,
      status,
      reasonCode: code || null,
      checkedAt: new Date(now).toISOString(),
    });
    lastWritten.set(key, { status, at: now });
  } catch (err) {
    // Health tracking must never break a sale or a sync.
    console.error(`[connectionHealth] could not save ${platform} status: ${err.message}`);
  }
}

/**
 * Runs a token load for one tenant and records what happened. A failure is
 * rethrown with err.connectionState set, so retry logic can tell a dead login
 * (do not retry) from a store that is down (retry).
 */
async function guardToken({ platform, tenantId, load, now = Date.now }) {
  try {
    const token = await load();
    await recordHealth({ platform, tenantId, status: STATUS.OK, code: null, now: now() });
    return token;
  } catch (err) {
    const status = classifyError(err);
    err.connectionState = status;
    await recordHealth({ platform, tenantId, status, code: errorCode(err), now: now() });
    throw err;
  }
}

/** Owner tenant that holds the shared-token rows, or null when not configured. */
function sharedTenantId(env) {
  return (env && env.PLATFORM_OWNER_TENANT_ID) || null;
}

/** Checks one shared owner token. Returns { status, detail, code }. Never throws. */
async function checkSharedToken(platform, { env = process.env, fetchImpl = fetch, inspect = inspectMetaToken } = {}) {
  if (platform === "facebook") {
    if (!env.FB_ACCESS_TOKEN) return { status: STATUS.NOT_CONNECTED, detail: "Facebook token is not set on this server." };
    if (!env.FB_APP_ID || !env.FB_APP_SECRET) {
      return { status: STATUS.UNKNOWN, detail: "Cannot verify the Facebook token: app credentials are not set on this server." };
    }
    const r = await inspect({ token: env.FB_ACCESS_TOKEN, appId: env.FB_APP_ID, appSecret: env.FB_APP_SECRET, fetchImpl });
    if (r.transport) return { status: STATUS.DOWN, detail: "Facebook did not answer the token check.", code: "transport" };
    if (r.valid) {
      const days = typeof r.daysLeft === "number" ? ` Expires in ${r.daysLeft} day(s).` : "";
      return { status: STATUS.OK, detail: `Facebook token is valid.${days}` };
    }
    return { status: STATUS.NEEDS_RECONNECT, detail: "Facebook token is expired or invalid. A new login is needed on the server.", code: "token_invalid" };
  }
  if (platform === "instagram") {
    if (!env.IG_ACCESS_TOKEN) return { status: STATUS.NOT_CONNECTED, detail: "Instagram token is not set on this server." };
    let res;
    try {
      res = await fetchImpl(`${IG_GRAPH}/me?fields=id&access_token=${encodeURIComponent(env.IG_ACCESS_TOKEN)}`, {
        method: "GET",
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      return { status: STATUS.DOWN, detail: "Instagram did not answer the token check.", code: "transport" };
    }
    if (res.status >= 500) return { status: STATUS.DOWN, detail: "Instagram is not responding.", code: "http_5xx" };
    const body = await res.json().catch(() => null);
    if (body && body.id) return { status: STATUS.OK, detail: "Instagram token is valid." };
    return { status: STATUS.NEEDS_RECONNECT, detail: "Instagram token was refused. A new login is needed on the server.", code: "token_invalid" };
  }
  if (platform === "bonanza") {
    if (!env.BONANZA_ACCESS_TOKEN) return { status: STATUS.NOT_CONNECTED, detail: "Bonanza token is not set on this server." };
    return { status: STATUS.UNKNOWN, detail: "No read check is wired for Bonanza yet, so the token is not verified." };
  }
  return { status: STATUS.UNKNOWN, detail: "Unknown platform." };
}

/**
 * Before a shared-token call: check (at most every 30 minutes) and record.
 * Throws only when the token is known to need a new login, so the call is not
 * attempted with a dead token. A store that is down or unknown does not block.
 */
async function envGate(platform, { env = process.env, fetchImpl = fetch, inspect, now = Date.now } = {}) {
  const t = now();
  let result = envChecks.get(platform);
  if (!result || t - result.at >= ENV_CHECK_EVERY_MS) {
    result = { at: t, ...(await checkSharedToken(platform, { env, fetchImpl, inspect })) };
    envChecks.set(platform, result);
  }
  await recordHealth({ platform, tenantId: sharedTenantId(env), status: result.status, code: result.code || null, now: t });
  if (result.status === STATUS.NEEDS_RECONNECT) {
    const err = new Error(`${STORE_LABELS[platform]} needs reconnect. ${result.detail}`);
    err.statusCode = 409;
    err.code = `${platform}_needs_reconnect`;
    err.connectionState = STATUS.NEEDS_RECONNECT;
    throw err;
  }
  return result;
}

module.exports = {
  STATUS,
  STORE_LABELS,
  TENANT_PLATFORMS,
  SHARED_PLATFORMS,
  classifyError,
  guardToken,
  envGate,
  checkSharedToken,
  recordHealth,
  setStoreForTests,
  sharedTenantId,
};

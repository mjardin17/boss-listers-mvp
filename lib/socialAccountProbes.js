"use strict";
// lib/socialAccountProbes.js
// Key Keeper Step 2 — scheduled cheap read-only checks for every posting account.
//
// Each account gets ONE safe GET (who-am-I / account info). Nothing here posts,
// publishes, uploads or changes anything on any social site — every URL below is
// an identity read. Results are stored in the existing connection-health rows
// (store_connection_health) with the last time the account actually worked, a
// plain-words reason, and the one-tap fix link. Tokens never appear in a result,
// a log line or a stored row.

const { STATUS } = require("./channels/connectionHealth");
const { upsertHealth, listHealth } = require("./channels/connectionHealthStore");
const { rest } = require("./supabaseRest");
const socialAuth = require("./socialMediaAuth");
const credentialsStore = require("./supabaseCredentials");
const pinterestTenant = require("./pinterestTenant");

// Marketplaces this workspace does not use: never checked, never flagged.
const UNUSED_MARKETPLACES = new Set(["amazon", "etsy", "tiktok-shop"]);

const GRAPH_TIMEOUT_MS = 10_000;

/** Plain words Joshua can act on. No upstream error codes are ever shown. */
const PLAIN_REASONS = {
  ok: (label) => `${label} answered its read-only account check — this login is working.`,
  expired: (label) => `The saved ${label} login expired or was revoked. Reconnect ${label} once and it will look after itself.`,
  signin_again: (label) => `${label} needs you to sign in again and approve the permissions it asks for.`,
  testing_mode: () => socialAuth.YOUTUBE_TESTING_MODE_WARNING,
  missing_board: (label) => `${label} is connected, but no board is picked yet. Pick a board once so pins have somewhere to go.`,
  unreachable: (label) => `${label} could not be reached just now. Buddy will try again on the next scheduled check.`,
  not_connected: (label) => `${label} is not connected yet. Connect it once and Buddy will keep it alive.`,
  no_token: (label) => `No saved ${label} login was found. Connect it once and Buddy will keep it alive.`,
};

/**
 * One safe GET per account: an identity read, never a publish endpoint.
 * `identifier` pulls a safe handle out of the reply (never a token).
 */
const PROBES = {
  facebook: {
    url: (env) => `https://graph.facebook.com/v18.0/${encodeURIComponent(env.FB_PAGE_ID || "me")}?fields=id,name`,
    identifier: (data) => data?.name || data?.id || null,
  },
  instagram: {
    url: () => "https://graph.instagram.com/me?fields=username,id",
    identifier: (data) => data?.username || null,
  },
  threads: {
    url: () => "https://graph.threads.net/v1.0/me?fields=id,username",
    identifier: (data) => data?.username || null,
  },
  linkedin: {
    url: () => "https://api.linkedin.com/v2/userinfo",
    identifier: (data) => data?.name || data?.sub || null,
  },
  pinterest: {
    url: (env, login) => `${pinterestTenant.pinterestEnvironment(login?.apiEnvironment || env.PINTEREST_API_ENV).apiBase}${pinterestTenant.pinterestAccountPath(login?.scopes)}`,
    identifier: (data) => { const username = pinterestTenant.pinterestAccountIdentifier(data); return username ? `@${username}` : null; },
  },
  tiktok: {
    url: () => "https://open.tiktokapis.com/v2/user/info/?fields=open_id,display_name",
    identifier: (data) => data?.data?.user?.display_name || data?.data?.user?.open_id || null,
    // TikTok answers 200 with an error block when it refuses a token.
    refused: (data) => Boolean(data?.error?.code && data.error.code !== "ok"),
  },
  twitter: {
    url: () => "https://api.twitter.com/2/users/me",
    identifier: (data) => (data?.data?.username ? `@${data.data.username}` : null),
  },
  youtube: {
    url: () => "https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true",
    identifier: (data) => data?.items?.[0]?.snippet?.title || null,
  },
  bluesky: {
    url: () => "https://bsky.social/xrpc/com.atproto.server.getSession",
    identifier: (data) => data?.handle || data?.did || null,
  },
};

/**
 * Every posting account Joshua asked for, and where its login comes from:
 * "settings" = the shared server key, "store" = the encrypted credential store,
 * "pinterest" = the tenant Pinterest connection (store first, env fallback).
 */
const POSTING_ACCOUNTS = Object.freeze([
  { id: "facebook-page", label: "Facebook Page", healthPlatform: "facebook", probe: "facebook", source: "settings", settingsToken: (env) => env.FB_ACCESS_TOKEN, fixUrl: "/connected-accounts?connect=facebook" },
  { id: "instagram", label: "Instagram", healthPlatform: "instagram", probe: "instagram", source: "settings-or-store", settingsToken: (env) => env.IG_ACCESS_TOKEN || env.INSTAGRAM_ACCESS_TOKEN, oauthPlatform: "instagram", fixUrl: "/key-station?site=social-instagram&mode=reconnect" },
  { id: "threads", label: "Threads", healthPlatform: "social-threads", probe: "threads", source: "store", oauthPlatform: "threads", fixUrl: "/key-station?site=social-threads&mode=reconnect" },
  { id: "linkedin", label: "LinkedIn", healthPlatform: "social-linkedin", probe: "linkedin", source: "store", oauthPlatform: "linkedin", fixUrl: "/key-station?site=social-linkedin&mode=reconnect" },
  { id: "pinterest", label: "Pinterest", healthPlatform: "social-pinterest", probe: "pinterest", source: "pinterest", oauthPlatform: "pinterest", fixUrl: "/key-station?site=pinterest&mode=reconnect" },
  { id: "tiktok", label: "TikTok", healthPlatform: "social-tiktok", probe: "tiktok", source: "store", oauthPlatform: "tiktok", fixUrl: "/key-station?site=social-tiktok&mode=reconnect" },
  { id: "x", label: "X (Twitter)", healthPlatform: "social-twitter", probe: "twitter", source: "store", oauthPlatform: "twitter", fixUrl: "/key-station?site=social-twitter&mode=reconnect" },
  { id: "youtube", label: "YouTube", healthPlatform: "social-youtube", probe: "youtube", source: "store", oauthPlatform: "youtube", fixUrl: "/key-station?site=social-youtube&mode=reconnect" },
  // Only checked when a Bluesky login is actually saved; Boss Listers has no
  // Bluesky connection screen today, so this stays "not connected" until one exists.
  { id: "bluesky", label: "Bluesky", healthPlatform: "social-bluesky", probe: "bluesky", source: "store", oauthPlatform: "bluesky", fixUrl: "/connected-accounts", optional: true },
]);

const FAILURE_TEXT = (error) => String(error?.message || error || "");

/** Plain-words verdict from a refused/failed read-only check. */
function plainVerdict({ account, error, youtubeRefused }) {
  const text = FAILURE_TEXT(error);
  const status = Number(error?.statusCode || error?.status || text.match(/([45]\d\d)/)?.[1] || 0);
  const refused = /invalid_grant|expired|revoked|invalid.*token|unauthorized|http (401)/i.test(text) || status === 401;
  const needsSignIn = /permission|scope|forbidden|not authorized|http 403/i.test(text) || status === 403;
  if (account.probe === "youtube" && (youtubeRefused || /invalid[_ ]grant/i.test(text))) {
    return { status: STATUS.NEEDS_RECONNECT, reasonCode: "app_in_testing_mode", reason: PLAIN_REASONS.testing_mode() };
  }
  if (needsSignIn) return { status: STATUS.NEEDS_RECONNECT, reasonCode: "needs_sign_in_again", reason: PLAIN_REASONS.signin_again(account.label) };
  if (refused) return { status: STATUS.NEEDS_RECONNECT, reasonCode: "expired", reason: PLAIN_REASONS.expired(account.label) };
  return { status: STATUS.DOWN, reasonCode: "unreachable", reason: PLAIN_REASONS.unreachable(account.label) };
}

/**
 * On a scheduled run nobody is signed in, so the owner's user id for a saved
 * login is read from the credential store itself (id only — never a token).
 */
async function findStoredUserId(platform, env) {
  try {
    const rows = await rest(env, "GET", `/social_media_credentials?select=user_id&platform=eq.${encodeURIComponent(platform)}&limit=1`);
    return rows?.[0]?.user_id || null;
  } catch {
    return null;
  }
}

/** The saved login for one account: settings key, encrypted store, or Pinterest connection. */
async function readSavedLogin(account, { env, userId, tenantId, now, fetchImpl, getStored, resolvePinterest, findUserId }) {
  if (account.source === "settings") {
    const token = String(account.settingsToken(env) || "").trim();
    return token ? { accessToken: token } : null;
  }
  if (account.source === "settings-or-store") {
    const token = String(account.settingsToken(env) || "").trim();
    if (token) return { accessToken: token };
  }
  if (account.source === "pinterest") {
    const resolved = await resolvePinterest(tenantId, { env, fetchImpl, now });
    if (!resolved?.accessToken) return null;
    return { accessToken: resolved.accessToken, boardId: resolved.boardId || null, scopes: resolved.scopes || [], apiEnvironment: resolved.apiEnvironment || null, fromStore: resolved.source === "store" };
  }
  const ownerUserId = userId || (await findUserId(account.oauthPlatform, env));
  if (!ownerUserId) return null;
  const stored = await getStored(env, ownerUserId, account.oauthPlatform);
  return stored?.accessToken ? stored : null;
}

/**
 * The scheduled pass: one cheap read-only GET per posting account, stored in
 * the existing connection-health rows with last_ok, a plain reason and a fix link.
 */
async function runPostingAccountChecks({
  env = process.env,
  now = Date.now(),
  fetchImpl = fetch,
  userId = null,
  tenantId = null,
  accounts = POSTING_ACCOUNTS,
  getStored = credentialsStore.getSocialMediaCredentials,
  resolvePinterest = pinterestTenant.resolvePinterestCredentials,
  saveHealth = upsertHealth,
  readHealth = listHealth,
  findUserId = findStoredUserId,
  resolveOwner = null,
} = {}) {
  const checkedAt = new Date(now).toISOString();
  const ownerTenantId = tenantId || env.PLATFORM_OWNER_TENANT_ID || null;
  let effectiveUserId = userId;
  if (!effectiveUserId && typeof resolveOwner === "function") {
    try {
      effectiveUserId = (await resolveOwner()) || null;
    } catch {
      effectiveUserId = null;
    }
  }
  // The previous rows carry the last time each account really worked, so a
  // failure today never erases that history.
  const previous = new Map();
  if (ownerTenantId) {
    try {
      for (const row of await readHealth(ownerTenantId, env)) previous.set(row.platform, row);
    } catch {
      /* history is optional — a missing table must not stop the check */
    }
  }

  const results = [];
  for (const account of accounts) {
    if (UNUSED_MARKETPLACES.has(account.id)) continue; // Amazon, Etsy, TikTok Shop: never flagged.
    const probe = PROBES[account.probe];
    const lastOkBefore = previous.get(account.healthPlatform)?.last_ok_at || null;
    let result;
    let login = null;
    let loginError = null;
    if (account.probe === "pinterest" && pinterestTenant.pinterestEnvironment(env.PINTEREST_API_ENV).mode === "trial") {
      const warning = pinterestTenant.trialWarning();
      result = { id: account.id, label: account.label, platform: account.healthPlatform, status: STATUS.NEEDS_RECONNECT, reasonCode: warning.reasonCode, reason: warning.detail, fixUrl: warning.fixUrl, identifier: null, lastOkAt: lastOkBefore, checkedAt };
      results.push(result);
      if (ownerTenantId) { try { await saveHealth({ tenantId: ownerTenantId, platform: account.healthPlatform, status: result.status, reasonCode: result.reasonCode, reasonText: result.reason, fixUrl: result.fixUrl, lastOkAt: lastOkBefore, checkedAt }, env); } catch { /* optional */ } }
      continue;
    }
    try {
      login = await readSavedLogin(account, {
        env,
        userId: effectiveUserId,
        tenantId: ownerTenantId,
        now,
        fetchImpl,
        getStored,
        resolvePinterest,
        findUserId,
      });
    } catch (error) {
      login = null;
      loginError = error;
    }

    if (account.probe === "pinterest" && ["trial", "app_access", "missing_permission"].includes(loginError?.reasonCode)) {
      result = { id: account.id, label: account.label, platform: account.healthPlatform, status: STATUS.NEEDS_RECONNECT, reasonCode: loginError.reasonCode, reason: loginError.message, fixUrl: loginError.fixUrl, identifier: null, lastOkAt: lastOkBefore, checkedAt };
    } else if (!login?.accessToken) {
      const reasonCode = account.optional ? "not_connected" : "no_saved_login";
      result = {
        id: account.id,
        label: account.label,
        platform: account.healthPlatform,
        status: STATUS.NOT_CONNECTED,
        reasonCode,
        reason: account.optional ? PLAIN_REASONS.not_connected(account.label) : PLAIN_REASONS.no_token(account.label),
        fixUrl: account.fixUrl,
        identifier: null,
        lastOkAt: lastOkBefore,
        checkedAt,
      };
    } else {
      try {
        const response = await fetchImpl(probe.url(env, login), {
          method: "GET",
          headers: { Authorization: `Bearer ${login.accessToken}` },
          signal: AbortSignal.timeout(GRAPH_TIMEOUT_MS),
        });
        const data = await response.json().catch(() => ({}));
        const youtubeRefused = !response.ok && /invalid[_ ]grant/i.test(JSON.stringify(data || {}));
        if (!response.ok || probe.refused?.(data)) {
          const error = account.probe === "pinterest"
            ? pinterestTenant.pinterestProviderError(response.status, data, `${account.label} check failed: HTTP ${response.status}`)
            : new Error(`${account.label} check failed: HTTP ${response.status}`);
          error.statusCode = error.statusCode || response.status;
          if (account.probe === "pinterest" && ["trial", "app_access", "missing_permission"].includes(error.reasonCode)) {
            result = { id: account.id, label: account.label, platform: account.healthPlatform, status: STATUS.NEEDS_RECONNECT, reasonCode: error.reasonCode, reason: error.message, fixUrl: error.fixUrl || account.fixUrl, identifier: null, lastOkAt: lastOkBefore, checkedAt };
          } else {
            Object.assign(result = {}, { id: account.id, label: account.label, platform: account.healthPlatform, fixUrl: account.fixUrl, identifier: null, lastOkAt: lastOkBefore, checkedAt }, plainVerdict({ account, error, youtubeRefused }));
          }
        } else if (account.source === "pinterest" && !login.boardId) {
          result = {
            id: account.id,
            label: account.label,
            platform: account.healthPlatform,
            status: STATUS.NEEDS_RECONNECT,
            reasonCode: "missing_board",
            reason: PLAIN_REASONS.missing_board(account.label),
            fixUrl: account.fixUrl,
            identifier: probe.identifier(data),
            lastOkAt: checkedAt, // the login itself answered fine — only the board is missing
            checkedAt,
          };
        } else {
          result = {
            id: account.id,
            label: account.label,
            platform: account.healthPlatform,
            status: STATUS.OK,
            reasonCode: null,
            reason: PLAIN_REASONS.ok(account.label),
            fixUrl: account.fixUrl,
            identifier: probe.identifier(data),
            lastOkAt: checkedAt,
            checkedAt,
          };
        }
      } catch (error) {
        result = Object.assign(
          { id: account.id, label: account.label, platform: account.healthPlatform, fixUrl: account.fixUrl, identifier: null, lastOkAt: lastOkBefore, checkedAt },
          plainVerdict({ account, error, youtubeRefused: false }),
        );
      }
    }

    if (ownerTenantId) {
      try {
        await saveHealth(
          {
            tenantId: ownerTenantId,
            platform: account.healthPlatform,
            status: result.status,
            reasonCode: result.reasonCode,
            reasonText: result.reason,
            fixUrl: result.fixUrl,
            lastOkAt: result.lastOkAt,
            checkedAt,
          },
          env,
        );
      } catch {
        // A health-row write must never stop the remaining checks.
      }
    }
    results.push(result);
  }

  const red = results.filter((row) => row.status === STATUS.NEEDS_RECONNECT || row.status === STATUS.DOWN).length;
  return {
    ok: true,
    checkedAt,
    checked: results.length,
    working: results.filter((row) => row.status === STATUS.OK).length,
    needsYou: red,
    notConnected: results.filter((row) => row.status === STATUS.NOT_CONNECTED).length,
    note: "Read-only account checks only — one safe GET per account, nothing was posted. Amazon, Etsy and TikTok Shop are not used and are never checked.",
    results,
  };
}

module.exports = { POSTING_ACCOUNTS, PROBES, PLAIN_REASONS, UNUSED_MARKETPLACES, plainVerdict, findStoredUserId, runPostingAccountChecks };

/**
 * The last stored result per posting account, straight from the existing
 * connection-health rows. No network call to any social site.
 */
async function readStoredAccountChecks({ env = process.env, tenantId = null, readHealth = listHealth } = {}) {
  const checkedAt = new Date().toISOString();
  const ownerTenantId = tenantId || env.PLATFORM_OWNER_TENANT_ID || null;
  if (!ownerTenantId || !env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
    return { ok: false, checkedAt, results: [], note: "Saved social check results are not available yet." };
  }
  let rows = [];
  try {
    rows = await readHealth(ownerTenantId, env);
  } catch {
    return { ok: false, checkedAt, results: [], note: "Saved social check results could not be read right now." };
  }
  const byPlatform = new Map((rows || []).map((row) => [row.platform, row]));
  const results = POSTING_ACCOUNTS.filter((account) => !UNUSED_MARKETPLACES.has(account.id)).map((account) => {
    const row = byPlatform.get(account.healthPlatform) || null;
    return {
      id: account.id,
      label: account.label,
      platform: account.healthPlatform,
      status: row ? row.status : STATUS.NOT_CONNECTED,
      reasonCode: row ? row.reason_code || null : "not_checked_yet",
      reason: row?.reason_text || `${account.label} has not been checked yet. Run the check once and Buddy will keep it up to date.`,
      fixUrl: row?.fix_url || account.fixUrl,
      lastOkAt: row?.last_ok_at || null,
      checkedAt: row?.checked_at || null,
    };
  });
  return {
    ok: true,
    checkedAt,
    fromStore: true,
    checked: results.length,
    working: results.filter((row) => row.status === STATUS.OK).length,
    needsYou: results.filter((row) => row.status === STATUS.NEEDS_RECONNECT || row.status === STATUS.DOWN).length,
    notConnected: results.filter((row) => row.status === STATUS.NOT_CONNECTED).length,
    note: "Last saved read-only check per posting account. Amazon, Etsy and TikTok Shop are not used and are never checked.",
    results,
  };
}

module.exports.readStoredAccountChecks = readStoredAccountChecks;

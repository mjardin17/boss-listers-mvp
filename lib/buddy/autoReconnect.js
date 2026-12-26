"use strict";
// lib/buddy/autoReconnect.js
// Auto-reconnect: refresh access tokens before they expire, on the existing
// schedules (the hourly authenticated connection-health check and the daily
// Morning Run), so the owner stops reconnecting things that fix themselves.
//
// Every refresh attempt is logged with a plain-words reason in
// token_refresh_log. Transient failures (timeouts, 5xx, rate limits) are
// retried with backoff and never alert. Only a platform that truly refuses —
// revoked authorization, missing consent, a scope it will not grant — is
// marked broken in connection_keeper_status once, which produces exactly one
// Buddy Live alert with a one-tap reconnect link; the next successful refresh
// marks it ok again. Tokens stay on the server: nothing here returns, logs or
// stores a token anywhere the browser can see.
const { API_CONNECTORS } = require("../channels/registry");
const socialAuth = require("../socialMediaAuth");
const credentials = require("../supabaseCredentials");
const pinterestTenant = require("../pinterestTenant");
const { resolveOwnerUserId } = require("../checker/owner");

const REFRESH_MIN_GAP_MS = 60 * 60 * 1000; // at most one refresh per platform per hour
const EXPIRY_WARNING_MS = 3 * 24 * 60 * 60 * 1000; // 3-day early warning & early refresh window
const SOCIAL_FRESH_BUFFER_MS = EXPIRY_WARNING_MS; // refresh social tokens within 3 days of expiry
const RETRY_BACKOFF_MS = [1000, 3000];

const SOCIAL_PLATFORMS = Object.freeze([
  "tiktok",
  "twitter",
  "youtube",
  "threads",
  "linkedin",
  "pinterest",
  "instagram",
  "facebook",
]);
const SELF_REFRESHING_SOCIAL = new Set(["instagram", "threads"]);
const UNUSED_MARKETPLACES = new Set(["amazon", "etsy", "tiktok-shop"]);

function stationReconnectUrl(id) {
  const stationPath = require("../keyStationSites").keyStationPathFor(id, "reconnect");
  return stationPath !== "/connected-accounts" ? stationPath : `/connected-accounts?connect=${id}`;
}

const MARKETPLACES = [
  { id: "ebay", label: "eBay", connector: "ebay" },
  { id: "etsy", label: "Etsy", connector: "etsy" },
  { id: "amazon", label: "Amazon Seller Central", connector: "amazon" },
  { id: "tiktok-shop", label: "TikTok Shop", connector: "tiktok-shop" },
  { id: "shopify", label: "Shopify", connector: "shopify", neverExpires: true },
];

const TRANSIENT_PATTERN =
  /timeout|timed?.?out|network|socket|ECONN|fetch failed|rate.?limit|HTTP 5\d\d|HTTP 429|did not respond|unavailable|aborted/i;
const CONSENT_PATTERN = new RegExp(
  `${socialAuth.CONSENT_FAILURE_PATTERN.source}|not connected|hasn.?t connected|no saved refresh token`,
  "i",
);

const minutes = (ms) => Math.max(1, Math.round(ms / 60000));
const trim = (text) =>
  String(text || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 180);

/** Consent vs retryable, from the platform's own words and status. */
function classify(error) {
  const message = trim(error?.message || error);
  const status = Number(error?.statusCode || error?.status || 0);
  const text = `${message} ${error?.ebayError || ""} ${error?.code || ""}`;
  if (["trial", "app_access", "missing_permission"].includes(error?.reasonCode)) return { kind: "consent", reason: message };
  if (CONSENT_PATTERN.test(text) || status === 401 || status === 403)
    return { kind: "consent", reason: message };
  if (TRANSIENT_PATTERN.test(text) || status >= 500 || status === 429 || status === 0)
    return { kind: "transient", reason: message };
  return { kind: "transient", reason: message };
}

/** Retries only transient failures, with the given backoff. */
async function attempt(action, { sleep, backoff = RETRY_BACKOFF_MS } = {}) {
  let last;
  for (let tries = 0; tries <= backoff.length; tries += 1) {
    try {
      return await action();
    } catch (error) {
      last = error;
      const { kind } = classify(error);
      if (kind !== "transient" || tries === backoff.length) throw error;
      await sleep(backoff[tries]);
    }
  }
  throw last;
}

async function readLastGood(db, owner, sinceIso) {
  try {
    const { data, error } = await db
      .from("token_refresh_log")
      .select("platform,outcome,created_at")
      .eq("tenant_id", owner)
      .eq("outcome", "refreshed")
      .gte("created_at", sinceIso);
    if (error) return new Map();
    const latest = new Map();
    for (const row of data || []) {
      const at = Date.parse(row.created_at);
      if (!latest.has(row.platform) || at > latest.get(row.platform)) latest.set(row.platform, at);
    }
    return latest;
  } catch {
    return new Map();
  }
}

async function logAttempt(db, owner, platform, outcome, reason) {
  try {
    const { error } = await db
      .from("token_refresh_log")
      .insert({ tenant_id: owner, platform, outcome, reason: trim(reason) });
    return !error;
  } catch {
    return false;
  }
}

async function markStatus(db, checkedAt, rows) {
  try {
    const { error } = await db.from("connection_keeper_status").upsert(rows, { onConflict: "id" });
    return !error;
  } catch {
    return false;
  }
}

/**
 * One scheduled auto-reconnect pass. Marketplace tokens refresh through the
 * existing connectors' own OAuth refresh (tenant refresh tokens, decrypted
 * server-side); social tokens refresh through the existing social OAuth
 * machinery and are re-stored encrypted in Supabase. `platforms` and
 * `connectors`/`social` are injectable for tests; production passes nothing.
 */
async function refresh(db, owner, options = {}) {
  const {
    userId = null,
    request = fetch,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    env = process.env,
    now = Date.now(),
    connectors = API_CONNECTORS,
    social = null,
    pinterest = null,
    socialRefresh = (platform, refreshToken) =>
      socialAuth.refreshAccessTokenDetailed(platform, refreshToken, { env, now, fetchImpl: request }),
    platforms = MARKETPLACES.filter((entry) => !UNUSED_MARKETPLACES.has(entry.id)).map((entry) => entry.id),
    socialPlatforms = SOCIAL_PLATFORMS,
  } = options;
  // YouTube's invalid_grant (and any other refusal) is reported in plain words.
  const plainSocialReason = (platformId, reason) =>
    typeof socialAuth.plainRefreshFailureReason === "function"
      ? socialAuth.plainRefreshFailureReason(platformId, reason, reason)
      : reason;
  const socialDeps = social || {
    listConnectedPlatforms: credentials.listConnectedPlatforms.bind(credentials),
    getCredentials: credentials.getSocialMediaCredentials.bind(credentials),
    storeCredentials: credentials.storeSocialMediaCredentials.bind(credentials),
  };
  const report = { fixed: [], consent: [], transient: [], skipped: [], expiring: [] };
  if (!owner) return report;
  const lastGood = await readLastGood(db, owner, new Date(now - REFRESH_MIN_GAP_MS).toISOString());
  const statusRows = [];
  const checkedAt = new Date(now).toISOString();

  for (const entry of MARKETPLACES) {
    // Amazon, Etsy and TikTok Shop are not used for this workspace. They are
    // never refreshed, never logged as failures and never written as broken —
    // always shown as "not used", even when a caller names them explicitly.
    if (UNUSED_MARKETPLACES.has(entry.id)) {
      report.skipped.push({
        platform: entry.id,
        label: entry.label,
        notUsed: true,
        reason: `${entry.label} is not used for this workspace`,
      });
      continue;
    }
    if (!platforms.includes(entry.id)) continue;
    const connector = connectors[entry.connector];
    if (!connector || typeof connector._getAccessToken !== "function") {
      report.skipped.push({
        platform: entry.id,
        label: entry.label,
        reason: `no automatic refresh path for ${entry.label} in Boss Listers`,
      });
      continue;
    }
    const last = lastGood.get(entry.id);
    if (last != null && now - last < REFRESH_MIN_GAP_MS) {
      report.skipped.push({
        platform: entry.id,
        label: entry.label,
        reason: `still fresh — ${entry.label} tokens were refreshed ${minutes(now - last)} min ago`,
      });
      continue;
    }
    try {
      await attempt(() => connector._getAccessToken(owner), { sleep });
      const reason = entry.neverExpires
        ? `checked ${entry.label} — its tokens do not expire until the app is uninstalled, so there is nothing to refresh`
        : `scheduled refresh before expiry — ${entry.label} access tokens last hours, and the last refresh was ${last ? `${minutes(now - last)} min ago` : "more than an hour ago"}`;
      report.fixed.push({ platform: entry.id, label: entry.label, reason });
      await logAttempt(db, owner, entry.id, "refreshed", reason);
      statusRows.push({
        id: entry.id,
        label: entry.label,
        status: "ok",
        checked_at: checkedAt,
        detail: "ok",
      });
    } catch (error) {
      const { kind, reason } = classify(error);
      if (kind === "transient") {
        report.transient.push({ platform: entry.id, label: entry.label, reason });
        await logAttempt(
          db,
          owner,
          entry.id,
          "transient_failure",
          `${reason} — Buddy will try again next run and never alerts for this`,
        );
      } else {
        report.consent.push({
          platform: entry.id,
          label: entry.label,
          reason,
          reconnectUrl: stationReconnectUrl(entry.id),
        });
        await logAttempt(db, owner, entry.id, "needs_consent", `${reason} — reconnect needed`);
        statusRows.push({
          id: entry.id,
          label: entry.label,
          status: "broken",
          checked_at: checkedAt,
          detail: "expired",
        });
      }
    }
  }

  // On scheduled runs (such as Morning Run) where no browser session exists,
  // resolve the workspace owner's user_id so all 8 social accounts refresh daily.
  let effectiveUserId = userId;
  if (!effectiveUserId && db) {
    try {
      const resolved = await resolveOwnerUserId(db, owner);
      if (resolved?.ok && resolved.userId) effectiveUserId = resolved.userId;
    } catch {
      effectiveUserId = null;
    }
  }

  const wantedSocial = new Set(Array.isArray(socialPlatforms) ? socialPlatforms : SOCIAL_PLATFORMS);

  if (effectiveUserId) {
    let connected = [];
    try {
      connected = await socialDeps.listConnectedPlatforms(env, effectiveUserId);
    } catch {
      report.skipped.push({
        platform: "social",
        label: "Social accounts",
        reason: "the social credential store could not be read this run; nothing was refreshed",
      });
    }
    for (const connection of connected) {
      const id = String(connection?.platform || "").trim().toLowerCase();
      const config = socialAuth.OAUTH_CONFIGS[id];
      if (!id || !config || !wantedSocial.has(id)) continue;
      if (id === "pinterest" && !social) continue; // tenant-bound Pinterest runs via pinterest_connections below
      const statusId = `social-${id}`;
      let creds = null;
      try {
        creds = await socialDeps.getCredentials(env, effectiveUserId, id);
      } catch {
        report.skipped.push({
          platform: statusId,
          label: config.name,
          reason: "the saved credentials could not be read this run",
        });
        continue;
      }
      const refreshSecret = creds?.refreshToken || (SELF_REFRESHING_SOCIAL.has(id) ? creds?.accessToken : null);
      if (!creds || !refreshSecret) {
        const expiresAt = Number(creds?.expiresAt || 0);
        if (expiresAt > now && expiresAt <= now + EXPIRY_WARNING_MS) {
          const daysLeft = Math.max(1, Math.ceil((expiresAt - now) / 86400000));
          const warnReason = `${config.name} login expires in ${daysLeft} day${daysLeft === 1 ? "" : "s"} and cannot auto-refresh without a refresh token`;
          report.expiring.push({
            platform: statusId,
            label: config.name,
            daysLeft,
            expiresAt: new Date(expiresAt).toISOString(),
            reason: warnReason,
            reconnectUrl: stationReconnectUrl(statusId),
          });
          statusRows.push({
            id: statusId,
            label: `${config.name} social account`,
            status: "expiring_soon",
            checked_at: checkedAt,
            detail: "expiring_soon",
          });
        }
        report.skipped.push({
          platform: statusId,
          label: config.name,
          reason: `no refresh token saved for ${config.name} — reconnect once and it will refresh itself from then on`,
        });
        continue;
      }
      const last = lastGood.get(statusId);
      const expiresAt = Number(creds.expiresAt || 0);
      const fresh = expiresAt > now + SOCIAL_FRESH_BUFFER_MS;
      if (fresh) {
        report.skipped.push({
          platform: statusId,
          label: config.name,
          reason: `${config.name} still has over a day of token left${last ? ` and was refreshed ${minutes(now - last)} min ago` : ""}`,
        });
        continue;
      }
      try {
        const out = await attempt(() => socialRefresh(id, refreshSecret), { sleep });
        if (!out.ok) {
          if (out.kind === "consent") {
            const consentReason = plainSocialReason(id, out.reason);
            report.consent.push({
              platform: statusId,
              label: config.name,
              reason: consentReason,
              reconnectUrl: `/social?connect=${id}`,
            });
            await logAttempt(db, owner, statusId, "needs_consent", `${consentReason} — reconnect needed`);
            statusRows.push({
              id: statusId,
              label: `${config.name} social account`,
              status: "broken",
              checked_at: checkedAt,
              detail: "expired",
            });
          } else {
            report.transient.push({ platform: statusId, label: config.name, reason: out.reason });
            await logAttempt(
              db,
              owner,
              statusId,
              "transient_failure",
              `${out.reason} — Buddy will try again next run and never alerts for this`,
            );
          }
          continue;
        }
        // Save rotated refresh tokens immediately (TikTok and X rotate them on
        // every refresh; losing a rotated token forces a manual reconnect).
        const nextRefreshToken = out.token.refreshToken || refreshSecret || null;
        const rotated = Boolean(out.token.refreshToken && out.token.refreshToken !== creds.refreshToken);
        const merged = {
          ...out.token,
          refreshToken: nextRefreshToken,
          scopes: out.token.scopes && out.token.scopes.length ? out.token.scopes : creds.scopes || [],
          accountIdentifier: creds.accountIdentifier || null,
          additionalData: creds.additionalData || {},
        };
        await socialDeps.storeCredentials(env, effectiveUserId, id, merged);
        const rotatedNote = rotated ? "; rotated refresh token saved" : "";
        const reason =
          expiresAt > now
            ? `${config.name} access token expires in ${minutes(expiresAt - now)} min — refreshed now, saved encrypted server-side${rotatedNote}`
            : `${config.name} access token had ${expiresAt ? `expired ${minutes(now - expiresAt)} min ago` : "no expiry on record"} — refreshed and saved encrypted server-side${rotatedNote}`;
        report.fixed.push({ platform: statusId, label: config.name, reason, rotated });
        await logAttempt(db, owner, statusId, "refreshed", reason);
        statusRows.push({
          id: statusId,
          label: `${config.name} social account`,
          status: "ok",
          checked_at: checkedAt,
          detail: "ok",
        });
      } catch (error) {
        const { kind, reason: rawReason } = classify(error);
        const reason = plainSocialReason(id, rawReason);
        if (kind === "transient") {
          report.transient.push({ platform: statusId, label: config.name, reason });
          await logAttempt(
            db,
            owner,
            statusId,
            "transient_failure",
            `${reason} — Buddy will try again next run and never alerts for this`,
          );
        } else {
          report.consent.push({
            platform: statusId,
            label: config.name,
            reason,
            reconnectUrl: `/social?connect=${id}`,
          });
          await logAttempt(db, owner, statusId, "needs_consent", `${reason} — reconnect needed`);
          statusRows.push({
            id: statusId,
            label: `${config.name} social account`,
            status: "broken",
            checked_at: checkedAt,
            detail: "expired",
          });
        }
      }
    }
  } else {
    report.skipped.push({
      platform: "social",
      label: "Social accounts",
      reason:
        "no signed-in owner session on this run — social refresh happens on the hourly connection check instead",
    });
  }

  // Tenant-bound Pinterest OAuth (30-day access / 1-year continuous refresh stored in pinterest_connections).
  const canCheckPinterest =
    wantedSocial.has("pinterest") &&
    (Boolean(pinterest) || Boolean(env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY && env.SECRET_KEY));
  if (canCheckPinterest) {
    const pinterestDeps = pinterest || {
      getCredentials: (tId) => pinterestTenant.getPinterestCredentials(tId, env),
      refreshIfNeeded: (tId) => pinterestTenant.refreshPinterestCredentialsIfNeeded(tId, { env, fetchImpl: request, now }),
    };
    const statusId = "social-pinterest";
    try {
      const before = await pinterestDeps.getCredentials(owner);
      if (before) {
        const accessExpiresAt = Number(before.expiresAt || 0);
        const refreshExpiresAt = Number(before.refreshTokenExpiresAt || 0);
        const due =
          (accessExpiresAt > 0 && accessExpiresAt <= now + SOCIAL_FRESH_BUFFER_MS) ||
          (refreshExpiresAt > 0 && refreshExpiresAt <= now + SOCIAL_FRESH_BUFFER_MS);
        if (!due) {
          report.skipped.push({
            platform: statusId,
            label: "Pinterest",
            reason: "Pinterest still has over a day of token left",
          });
        } else {
          const updated = await attempt(() => pinterestDeps.refreshIfNeeded(owner), { sleep });
          const rotated = Boolean(updated?.refreshToken && updated.refreshToken !== before.refreshToken);
          const nextRefreshExp = Number(updated?.refreshTokenExpiresAt || 0);
          const expiringSoon = nextRefreshExp > 0 && nextRefreshExp <= now + EXPIRY_WARNING_MS;
          const reason = `Pinterest access token refreshed before expiry and saved encrypted server-side${rotated ? "; rotated refresh token saved" : ""}`;
          report.fixed.push({ platform: statusId, label: "Pinterest", reason, rotated });
          await logAttempt(db, owner, statusId, "refreshed", reason);
          if (expiringSoon) {
            const daysLeft = Math.max(1, Math.ceil((nextRefreshExp - now) / 86400000));
            report.expiring.push({
              platform: statusId,
              label: "Pinterest",
              daysLeft,
              expiresAt: new Date(nextRefreshExp).toISOString(),
              reason: `Pinterest refresh token expires in ${daysLeft} day${daysLeft === 1 ? "" : "s"} — reconnect once to renew`,
              reconnectUrl: "/connected-accounts?connect=pinterest",
            });
            statusRows.push({
              id: statusId,
              label: "Pinterest social account",
              status: "expiring_soon",
              checked_at: checkedAt,
              detail: "expiring_soon",
            });
          } else {
            statusRows.push({
              id: statusId,
              label: "Pinterest social account",
              status: "ok",
              checked_at: checkedAt,
              detail: "ok",
            });
          }
        }
      }
    } catch (error) {
      const { kind, reason } = classify(error);
      if (kind === "transient") {
        report.transient.push({ platform: statusId, label: "Pinterest", reason });
        await logAttempt(
          db,
          owner,
          statusId,
          "transient_failure",
          `${reason} — Buddy will try again next run and never alerts for this`,
        );
      } else {
        report.consent.push({
          platform: statusId,
          label: "Pinterest",
          reason,
          reconnectUrl: error?.fixUrl || "/connected-accounts?connect=pinterest",
        });
        await logAttempt(db, owner, statusId, "needs_consent", `${reason} — reconnect needed`);
        statusRows.push({
          id: statusId,
          label: "Pinterest social account",
          status: "broken",
          checked_at: checkedAt,
          detail: "expired",
        });
      }
    }
  }

  if (statusRows.length) await markStatus(db, checkedAt, statusRows);
  return report;
}

/** The plain-words line Morning Run and the health check show. */
function morningLine(report) {
  if (!report) return "";
  const parts = [];
  if (report.fixed.length)
    parts.push(
      `Auto-reconnect fixed ${report.fixed.length} connection${report.fixed.length === 1 ? "" : "s"}: ${report.fixed
        .map((f) => `${f.label} (${f.reason})`)
        .join("; ")}`,
    );
  if (report.consent.length)
    parts.push(
      `${report.consent.length} connection${report.consent.length === 1 ? " needs" : "s need"} your yes: ${report.consent
        .map((c) => `${c.label} — ${c.reason}`)
        .join("; ")}`,
    );
  if (report.expiring && report.expiring.length)
    parts.push(
      `${report.expiring.length} connection${report.expiring.length === 1 ? " expires" : "s expire"} within 3 days: ${report.expiring
        .map((e) => `${e.label} (${e.daysLeft}d left)`)
        .join("; ")}`,
    );
  if (report.transient.length)
    parts.push(
      `${report.transient.length} platform${report.transient.length === 1 ? "" : "s"} could not be reached (${report.transient.map((t) => t.label).join(", ")}); Buddy will try again next run`,
    );
  if (!parts.length) return "";
  return `${parts.join(". ")}.`;
}

module.exports = {
  MARKETPLACES,
  SOCIAL_PLATFORMS,
  UNUSED_MARKETPLACES,
  REFRESH_MIN_GAP_MS,
  EXPIRY_WARNING_MS,
  SOCIAL_FRESH_BUFFER_MS,
  RETRY_BACKOFF_MS,
  classify,
  attempt,
  morningLine,
  refresh,
};

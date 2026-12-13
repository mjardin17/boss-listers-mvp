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

const REFRESH_MIN_GAP_MS = 60 * 60 * 1000; // at most one refresh per platform per hour
const SOCIAL_FRESH_BUFFER_MS = 24 * 60 * 60 * 1000; // social tokens with more than a day left stay untouched
const RETRY_BACKOFF_MS = [1000, 3000];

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
    socialRefresh = socialAuth.refreshAccessTokenDetailed.bind(socialAuth),
    platforms = MARKETPLACES.map((entry) => entry.id),
  } = options;
  const socialDeps = social || {
    listConnectedPlatforms: credentials.listConnectedPlatforms.bind(credentials),
    getCredentials: credentials.getSocialMediaCredentials.bind(credentials),
    storeCredentials: credentials.storeSocialMediaCredentials.bind(credentials),
  };
  const report = { fixed: [], consent: [], transient: [], skipped: [] };
  if (!owner) return report;
  void request; // reserved so a schedule can pass its fetch; nothing calls the network directly here.
  const lastGood = await readLastGood(db, owner, new Date(now - REFRESH_MIN_GAP_MS).toISOString());
  const statusRows = [];
  const checkedAt = new Date(now).toISOString();

  for (const entry of MARKETPLACES) {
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
          reconnectUrl: `/connected-accounts?connect=${entry.id}`,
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

  if (userId) {
    let connected = [];
    try {
      connected = await socialDeps.listConnectedPlatforms(env, userId);
    } catch {
      report.skipped.push({
        platform: "social",
        label: "Social accounts",
        reason: "the social credential store could not be read this run; nothing was refreshed",
      });
    }
    for (const connection of connected) {
      const id = String(connection?.platform || "").trim();
      const config = socialAuth.OAUTH_CONFIGS[id];
      if (!id || !config) continue;
      const statusId = `social-${id}`;
      let creds = null;
      try {
        creds = await socialDeps.getCredentials(env, userId, id);
      } catch {
        report.skipped.push({
          platform: statusId,
          label: config.name,
          reason: "the saved credentials could not be read this run",
        });
        continue;
      }
      if (!creds || !creds.refreshToken) {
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
        const out = await attempt(() => socialRefresh(id, creds.refreshToken), { sleep });
        if (!out.ok) {
          if (out.kind === "consent") {
            report.consent.push({
              platform: statusId,
              label: config.name,
              reason: out.reason,
              reconnectUrl: `/social?connect=${id}`,
            });
            await logAttempt(db, owner, statusId, "needs_consent", `${out.reason} — reconnect needed`);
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
        const merged = {
          ...out.token,
          scopes: out.token.scopes && out.token.scopes.length ? out.token.scopes : creds.scopes || [],
          accountIdentifier: creds.accountIdentifier || null,
          additionalData: creds.additionalData || {},
        };
        await socialDeps.storeCredentials(env, userId, id, merged);
        const reason =
          expiresAt > now
            ? `${config.name} access token expires in ${minutes(expiresAt - now)} min — refreshed now, saved encrypted server-side`
            : `${config.name} access token had ${expiresAt ? `expired ${minutes(now - expiresAt)} min ago` : "no expiry on record"} — refreshed and saved encrypted server-side`;
        report.fixed.push({ platform: statusId, label: config.name, reason });
        await logAttempt(db, owner, statusId, "refreshed", reason);
        statusRows.push({
          id: statusId,
          label: `${config.name} social account`,
          status: "ok",
          checked_at: checkedAt,
          detail: "ok",
        });
      } catch (error) {
        const { kind, reason } = classify(error);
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
  if (report.transient.length)
    parts.push(
      `${report.transient.length} platform${report.transient.length === 1 ? "" : "s"} could not be reached (${report.transient.map((t) => t.label).join(", ")}); Buddy will try again next run`,
    );
  if (!parts.length) return "";
  return `${parts.join(". ")}.`;
}

module.exports = {
  MARKETPLACES,
  REFRESH_MIN_GAP_MS,
  SOCIAL_FRESH_BUFFER_MS,
  RETRY_BACKOFF_MS,
  classify,
  attempt,
  morningLine,
  refresh,
};

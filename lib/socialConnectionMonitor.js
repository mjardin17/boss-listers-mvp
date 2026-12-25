// Scheduled live checks and proactive refreshes for social posting credentials.
// Uses the existing encrypted social_media_credentials store and connection-health rows.
const { rest } = require("./supabaseRest");
const { upsertHealth } = require("./channels/connectionHealthStore");
const { STATUS, classifyError } = require("./channels/connectionHealth");
const socialAuth = require("./socialMediaAuth");
const credentialsStore = require("./supabaseCredentials");
const pinterestTenant = require("./pinterestTenant");
const { sendConnectionKeeperPhoneAlerts } = require("./connectionKeeperAlerts");
const { runPostingAccountChecks } = require("./socialAccountProbes");

const SOCIAL_PLATFORMS = Object.freeze(["tiktok", "twitter", "youtube", "threads", "linkedin", "pinterest", "instagram", "facebook"]);
const EARLY_REFRESH_MS = 3 * 86400000;
const CONNECTION_STALE_MS = 3 * 60 * 60 * 1000;

function isConnectionCheckStale(checkedAt, now = Date.now(), maxAgeMs = CONNECTION_STALE_MS) {
  const ts = Date.parse(checkedAt || "");
  if (!Number.isFinite(ts)) return true;
  return now - ts >= maxAgeMs;
}

function keeperStatusFromMonitor(status, reasonCode) {
  if (status === STATUS.OK) return "ok";
  if (status === "expiring_soon" || reasonCode === "refresh_token_expiring" || reasonCode === "expiring_soon") return "expiring_soon";
  if (status === STATUS.NEEDS_RECONNECT) return "expired";
  if (status === STATUS.DOWN) return "broken";
  return null;
}

function classifySocialFailure(error) {
  const msg = String(error?.message || error || "");
  if (/invalid_grant|expired|revoked|unauthori[sz]ed|token.*(invalid|refused)|http (400|401|403)/i.test(msg)) return STATUS.NEEDS_RECONNECT;
  return classifyError(error);
}

/**
 * One scheduled pass. Does not publish content. Tokens are rotated and saved
 * before any live profile probe; responses/log rows never contain token values.
 */
async function runScheduledSocialChecks({
  env = process.env,
  now = Date.now(),
  restImpl = rest,
  saveHealth = upsertHealth,
  getCredentials = credentialsStore.getSocialMediaCredentials,
  refresh = credentialsStore.refreshCredentialsIfNeeded,
  profileFetchers = socialAuth.PROFILE_FETCHERS,
  pinterestApi = pinterestTenant,
  refreshWindowMs = EARLY_REFRESH_MS,
  sendAlerts = sendConnectionKeeperPhoneAlerts,
  alertFilePath = null,
  alertFetchImpl = fetch,
  runPostingChecks = runPostingAccountChecks,
  fetchImpl = fetch,
} = {}) {
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY || !env.SECRET_KEY) {
    return { ok: false, checked: 0, results: [], error: "social_monitor_configuration_missing" };
  }
  const ownerTenantId = env.PLATFORM_OWNER_TENANT_ID;
  let rows;
  try {
    const genericPlatforms = SOCIAL_PLATFORMS.filter((platform) => platform !== "pinterest");
    rows = await restImpl(env, "GET", `/social_media_credentials?select=user_id,platform&platform=in.(${genericPlatforms.join(",")})&limit=5000`);
  } catch {
    return { ok: false, checked: 0, results: [], error: "social_credentials_unavailable" };
  }
  const byPlatform = new Map(SOCIAL_PLATFORMS.map((platform) => [platform, []]));
  for (const row of rows || []) {
    const platform = String(row.platform || "").toLowerCase();
    if (row.user_id && byPlatform.has(platform)) byPlatform.get(platform).push(row.user_id);
  }
  const results = [];
  for (const platform of SOCIAL_PLATFORMS) {
    if (platform === "pinterest") continue; // Pinterest uses the existing tenant-bound credential table.
    const userIds = [...new Set(byPlatform.get(platform))];
    let status = userIds.length ? STATUS.OK : STATUS.NOT_CONNECTED;
    let reasonCode = null;
    // The owner workspace has one saved account per provider in normal use. If
    // multiple users have credentials, any failed stored login keeps the row red.
    for (const userId of userIds) {
      try {
        const before = await getCredentials(env, userId, platform);
        if (!before) continue;
        let refreshOutcome = null;
        const fresh = await refresh(env, userId, platform, {
          now,
          refreshWindowMs,
          log: async (logEnv, row) => {
            refreshOutcome = row;
            await credentialsStore.writeTokenRefreshLog(logEnv, row);
          },
        });
        if (refreshOutcome?.outcome === "failed" || refreshOutcome?.outcome === "needs_reconnect") {
          status = STATUS.NEEDS_RECONNECT;
          reasonCode = refreshOutcome.reasonCode || "refresh_rejected";
        }
        if (!fresh?.accessToken) {
          status = STATUS.NEEDS_RECONNECT;
          reasonCode = "credential_missing";
          continue;
        }
        if (Number(fresh.expiresAt || 0) > now && Number(fresh.expiresAt) <= now + refreshWindowMs && !fresh.refreshToken) {
          status = "expiring_soon";
          reasonCode = "refresh_token_missing";
        }
        const fetchProfile = profileFetchers[platform];
        if (!fetchProfile) {
          status = STATUS.DOWN;
          reasonCode = "profile_probe_unavailable";
          continue;
        }
        await fetchProfile(fresh.accessToken);
      } catch (error) {
        status = classifySocialFailure(error);
        reasonCode = status === STATUS.NEEDS_RECONNECT ? "credential_refused" : "provider_unavailable";
      }
    }
    if (ownerTenantId) {
      try {
        await saveHealth({
          tenantId: ownerTenantId,
          platform: `social-${platform}`,
          status,
          reasonCode,
          checkedAt: new Date(now).toISOString(),
        }, env);
      } catch {
        // A transient health-row write must not stop checks for other accounts.
      }
    }
    results.push({ platform, status, reasonCode, accounts: userIds.length });
  }
  let pinterestRows = [];
  let pinterestInventoryUnavailable = false;
  try {
    pinterestRows = await restImpl(env, "GET", "/pinterest_connections?select=tenant_id&limit=5000");
  } catch {
    pinterestInventoryUnavailable = true;
  }
  if (!pinterestRows?.length) {
    const status = pinterestInventoryUnavailable ? STATUS.DOWN : STATUS.NOT_CONNECTED;
    if (ownerTenantId) {
      try { await saveHealth({ tenantId: ownerTenantId, platform: "social-pinterest", status, reasonCode: pinterestInventoryUnavailable ? "connection_inventory_unavailable" : null, checkedAt: new Date(now).toISOString() }, env); } catch { /* keep running */ }
    }
    results.push({ platform: "pinterest", status, accounts: 0 });
  } else {
    let aggregateStatus = STATUS.OK;
    for (const connection of pinterestRows) {
      if (!connection.tenant_id) continue;
      let status = STATUS.OK;
      let reasonCode = null;
      try {
        const credentials = await pinterestApi.refreshPinterestCredentialsIfNeeded(connection.tenant_id, { env, now });
        if (!credentials?.accessToken) {
          status = STATUS.NEEDS_RECONNECT;
          reasonCode = "credential_missing";
        } else {
          const refreshExpiry = Number(credentials.refreshTokenExpiresAt || 0);
          if (refreshExpiry > now && refreshExpiry <= now + refreshWindowMs) {
            status = "expiring_soon";
            reasonCode = "refresh_token_expiring";
          } else if (refreshExpiry > 0 && refreshExpiry <= now) {
            status = STATUS.NEEDS_RECONNECT;
            reasonCode = "refresh_token_expired";
          }
          await pinterestApi.pinterestProfile(credentials.accessToken, pinterestApi.pinterestEnvironment(credentials.apiEnvironment || env.PINTEREST_API_ENV), { scopes: credentials.scopes });
        }
      } catch (error) {
        status = classifySocialFailure(error);
        reasonCode = status === STATUS.NEEDS_RECONNECT ? "credential_refused" : "provider_unavailable";
      }
      if (status === STATUS.NEEDS_RECONNECT || status === STATUS.DOWN || status === "expiring_soon") aggregateStatus = status;
      try { await saveHealth({ tenantId: connection.tenant_id, platform: "social-pinterest", status: status === "expiring_soon" ? STATUS.NEEDS_RECONNECT : status, reasonCode, checkedAt: new Date(now).toISOString() }, env); } catch { /* keep running */ }
    }
    results.push({ platform: "pinterest", status: aggregateStatus, reasonCode: aggregateStatus === "expiring_soon" ? "refresh_token_expiring" : null, accounts: pinterestRows.length });
  }
  const checkedAtIso = new Date(now).toISOString();
  // Keep connection_keeper_status rows fresh on schedule so social-* rows never go stale.
  if (ownerTenantId) {
    const keeperRows = results
      .map((row) => {
        const mapped = keeperStatusFromMonitor(row.status, row.reasonCode);
        if (!mapped) return null;
        const label = socialAuth.OAUTH_CONFIGS[row.platform]?.name || row.platform;
        return { id: `social-${row.platform}`, label: `${label} social account`, status: mapped, checked_at: checkedAtIso, detail: row.reasonCode || mapped };
      })
      .filter(Boolean);
    if (keeperRows.length) {
      try {
        await restImpl(env, "POST", "/connection_keeper_status?on_conflict=id", keeperRows, { Prefer: "resolution=merge-duplicates" });
      } catch { /* best effort; store_connection_health already saved */ }
    }
  }
  // Phone alerts: once per problem, again if worse, and "fixed" when recovered.
  let alerts = null;
  if (typeof sendAlerts === "function") {
    const alertItems = results.map((row) => {
      const label = socialAuth.OAUTH_CONFIGS[row.platform]?.name || row.platform;
      const mapped = row.status === "expiring_soon"
        ? "expiring_soon"
        : row.status === STATUS.OK
          ? "ok"
          : [STATUS.NEEDS_RECONNECT, STATUS.DOWN].includes(row.status)
            ? "broken"
            : "not_connected";
      return {
        id: `social-${row.platform}`,
        label,
        status: mapped,
        reasonCode: row.reasonCode || "",
        checkedAt: checkedAtIso,
        actionUrl: row.platform === "pinterest" ? "/connected-accounts?connect=pinterest" : `/connected-accounts?connect=social-${row.platform}`,
      };
    });
    try {
      alerts = await sendAlerts(alertItems, { env, filePath: alertFilePath, fetchImpl: alertFetchImpl, now });
    } catch {
      alerts = null;
    }
  }
  // Key Keeper Step 2: one cheap read-only GET for EVERY posting account
  // (Facebook Page, Instagram, Threads, LinkedIn, Pinterest, TikTok, X, YouTube,
  // Bluesky when connected). Never posts. Each result lands in the existing
  // connection-health rows with last_ok, a plain-words reason and the fix link.
  let postingAccounts = null;
  if (typeof runPostingChecks === "function") {
    try {
      postingAccounts = await runPostingChecks({ env, now, fetchImpl, tenantId: ownerTenantId, userId: null });
    } catch {
      postingAccounts = null;
    }
  }
  const red = results.filter((row) => [STATUS.NEEDS_RECONNECT, STATUS.DOWN, "expiring_soon"].includes(row.status)).length;
  return { ok: true, checked: results.length, accountsChecked: results.reduce((sum, row) => sum + row.accounts, 0), red, alerts, results, postingAccounts };
}

module.exports = { SOCIAL_PLATFORMS, EARLY_REFRESH_MS, CONNECTION_STALE_MS, isConnectionCheckStale, classifySocialFailure, runScheduledSocialChecks };

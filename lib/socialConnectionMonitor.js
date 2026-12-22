// Scheduled live checks and proactive refreshes for social posting credentials.
// Uses the existing encrypted social_media_credentials store and connection-health rows.
const { rest } = require("./supabaseRest");
const { upsertHealth } = require("./channels/connectionHealthStore");
const { STATUS, classifyError } = require("./channels/connectionHealth");
const socialAuth = require("./socialMediaAuth");
const credentialsStore = require("./supabaseCredentials");
const pinterestTenant = require("./pinterestTenant");

const SOCIAL_PLATFORMS = Object.freeze(["tiktok", "twitter", "youtube", "threads", "linkedin", "pinterest", "instagram", "facebook"]);
const EARLY_REFRESH_MS = 3 * 86400000;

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
        if (Number(fresh.expiresAt || 0) > 0 && Number(fresh.expiresAt) <= now + refreshWindowMs && !fresh.refreshToken) {
          status = STATUS.NEEDS_RECONNECT;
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
    results.push({ platform, status, accounts: userIds.length });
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
          if (refreshExpiry > 0 && refreshExpiry <= now + refreshWindowMs) {
            status = STATUS.NEEDS_RECONNECT;
            reasonCode = "refresh_token_expiring";
          }
          await pinterestApi.pinterestProfile(credentials.accessToken, pinterestApi.pinterestEnvironment(env.PINTEREST_API_ENV));
        }
      } catch (error) {
        status = classifySocialFailure(error);
        reasonCode = status === STATUS.NEEDS_RECONNECT ? "credential_refused" : "provider_unavailable";
      }
      if (status === STATUS.NEEDS_RECONNECT || status === STATUS.DOWN) aggregateStatus = status;
      try { await saveHealth({ tenantId: connection.tenant_id, platform: "social-pinterest", status, reasonCode, checkedAt: new Date(now).toISOString() }, env); } catch { /* keep running */ }
    }
    results.push({ platform: "pinterest", status: aggregateStatus, accounts: pinterestRows.length });
  }
  const red = results.filter((row) => [STATUS.NEEDS_RECONNECT, STATUS.DOWN].includes(row.status)).length;
  return { ok: true, checked: results.length, accountsChecked: results.reduce((sum, row) => sum + row.accounts, 0), red, results };
}

module.exports = { SOCIAL_PLATFORMS, EARLY_REFRESH_MS, classifySocialFailure, runScheduledSocialChecks };

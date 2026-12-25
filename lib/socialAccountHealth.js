"use strict";

const socialAuth = require("./socialMediaAuth");
const socialCredentials = require("./supabaseCredentials");
const pinterestTenant = require("./pinterestTenant");
const { FacebookConnector, InstagramConnector } = require("./channels/apiConnectors");

const EXPIRY_WARNING_MS = 3 * 24 * 60 * 60 * 1000;

function savedSettingsToken(platform, env = process.env) {
  if (platform === "facebook" && env.FB_ACCESS_TOKEN) {
    return { keyName: "FB_ACCESS_TOKEN", pageId: env.FB_PAGE_ID || "" };
  }
  if (platform === "instagram" && (env.IG_ACCESS_TOKEN || env.INSTAGRAM_ACCESS_TOKEN)) {
    return { keyName: env.IG_ACCESS_TOKEN ? "IG_ACCESS_TOKEN" : "INSTAGRAM_ACCESS_TOKEN" };
  }
  if (platform === "pinterest" && (env.PINTEREST_ACCESS_TOKEN || env.PINTEREST_TOKEN)) {
    return { keyName: env.PINTEREST_ACCESS_TOKEN ? "PINTEREST_ACCESS_TOKEN" : "PINTEREST_TOKEN" };
  }
  return null;
}

// Plain words for a refused login. YouTube's invalid_grant almost always means
// the Google app is still in Testing mode, where refresh tokens die after 7 days,
// so say that instead of echoing Google's error code at the owner.
function expiredDetail(platform, error) {
  if (String(platform || "").toLowerCase() !== "youtube") return undefined;
  const text = String(error?.message || error?.reason || error || "");
  if (text && !/invalid[_ ]grant|expired|revoked|invalid.*token|401|unauthorized/i.test(text)) return undefined;
  return socialAuth.YOUTUBE_TESTING_MODE_WARNING;
}

function failureKind(error) {
  const text = String(error?.message || error || "");
  const status = Number(error?.statusCode || error?.status || text.match(/(?:HTTP\s*)?([45]\d\d)/i)?.[1] || 0);
  if (status === 401 || /invalid[_ ]grant|invalid.*token|token.*invalid|expired|revoked|unauthorized/i.test(text)) return "expired";
  if (status === 403 || /permission|scope|forbidden|not authorized/i.test(text)) return "missing_permission";
  if (status === 429 || status >= 500 || /timeout|timed.?out|network|socket|ECONN|fetch failed|temporar|unavailable|rate.?limit/i.test(text)) return "network_problem";
  return "cannot_check";
}

function issueResult(platform, issue, source, extra = {}) {
  const label = socialAuth.OAUTH_CONFIGS[platform]?.name || platform;
  const actions = {
    working: `The saved ${label} key passed its official read-only check.`,
    expiring_soon: `The saved ${label} login will expire within 3 days. Tap Reconnect soon so it never dies on a posting day.`,
    expired: `The saved ${label} key was rejected or expired. Reconnect ${label} and replace that key.`,
    missing_permission: `The ${label} key is missing a required permission. Reconnect it and approve the requested permission.`,
    network_problem: `A network problem stopped the ${label} check. Key validity is unknown; Checker will retry.`,
    cannot_check: `Checker could not verify the saved ${label} login. Review the account setup and try again.`,
    not_connected: `No saved ${label} login or access key was found.`,
  };
  const keySaved = extra.keySaved !== undefined
    ? Boolean(extra.keySaved)
    : source === "settings" || ["working", "expiring_soon", "expired", "missing_permission", "network_problem"].includes(issue) && Boolean(source);
  return {
    platform,
    status: issue,
    source: source || null,
    keySaved,
    connectedBefore: keySaved,
    detail: extra.detail || actions[issue] || actions.cannot_check,
    action: issue === "expired" ? `Reconnect ${label} and replace the saved key.`
      : issue === "expiring_soon" ? `Reconnect ${label} before it expires.`
      : issue === "missing_permission" ? `Reconnect ${label} and approve the requested permission.`
      : issue === "not_connected" ? null : `Check ${label} connectivity, then retry.`,
    ...(extra.identifier ? { identifier: extra.identifier } : {}),
    ...(extra.connectedAt ? { connectedAt: extra.connectedAt } : {}),
    ...(extra.expiresAt ? { expiresAt: extra.expiresAt } : {}),
    ...(extra.daysLeft != null ? { daysLeft: extra.daysLeft } : {}),
    ...(extra.reasonCode ? { reasonCode: extra.reasonCode } : {}),
    ...(extra.fixUrl ? { fixUrl: extra.fixUrl } : {}),
  };
}

function connectorResult(platform, result, source) {
  if (result?.reasonCode === "working" || result?.status === "connected") {
    return { ...issueResult(platform, "working", source), detail: result.detail || `${socialAuth.OAUTH_CONFIGS[platform]?.name || platform} key works.`, identifier: result.identifier || null };
  }
  if (result?.reasonCode === "not_connected" || result?.status === "not_connected") return issueResult(platform, "not_connected", null, { detail: result.detail });
  if (result?.reasonCode === "expired") return issueResult(platform, "expired", source, { detail: `${result.detail || "The saved key was rejected."} Reconnect ${socialAuth.OAUTH_CONFIGS[platform]?.name || platform} and replace that key.` });
  if (result?.reasonCode === "missing_permission") return issueResult(platform, "missing_permission", source, { detail: result.detail || undefined });
  if (result?.reasonCode === "network_problem" || result?.retryable) return issueResult(platform, "network_problem", source, { detail: result.detail || undefined });
  if (result?.reasonCode === "incomplete_settings") return issueResult(platform, "cannot_check", source, { detail: result.detail || undefined });
  return issueResult(platform, "cannot_check", source, { detail: result?.detail || undefined });
}

async function checkSocialAccount(platform, {
  env = process.env,
  tenantId = null,
  userId = null,
  allowSharedSettings = false,
  live = true,
  now = Date.now(),
  fetchImpl = fetch,
  credentialStore = socialCredentials,
  pinterestStore = null,
  profileFetchers = socialAuth.PROFILE_FETCHERS,
  refreshTokenFn = socialAuth.refreshAccessToken,
  connectors = null,
} = {}) {
  // Pinterest OAuth lives in tenant-bound pinterest_connections; read that store first
  // before falling back to PINTEREST_ACCESS_TOKEN / legacy PINTEREST_TOKEN.
  const pinterestTenantId = platform === "pinterest"
    ? (tenantId || (allowSharedSettings ? env.PLATFORM_OWNER_TENANT_ID : null))
    : null;
  if (
    platform === "pinterest" &&
    pinterestTenantId &&
    (pinterestStore || (env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY && env.SECRET_KEY))
  ) {
    const store = pinterestStore || pinterestTenant;
    try {
      const stored = live
        ? await store.refreshPinterestCredentialsIfNeeded(pinterestTenantId, { env, fetchImpl, now })
        : await store.getPinterestCredentials(pinterestTenantId, env);
      if (stored?.accessToken) {
        if (!live) {
          return {
            ...issueResult("pinterest", "working", "database", {
              identifier: stored.accountIdentifier || null,
              expiresAt: stored.expiresAt ? new Date(stored.expiresAt).toISOString() : null,
            }),
            detail: "A saved Pinterest login is on file; run the live check to verify it.",
          };
        }
        const profile = await store.pinterestProfile(
          stored.accessToken,
          store.pinterestEnvironment(stored.apiEnvironment || env.PINTEREST_API_ENV),
          { fetchImpl, scopes: stored.scopes },
        );
        const refreshExp = Number(stored.refreshTokenExpiresAt || 0);
        const accessExp = Number(stored.expiresAt || 0);
        const fixedEnd = refreshExp > 0 ? refreshExp : (!stored.refreshToken && accessExp > 0 ? accessExp : 0);
        if (fixedEnd > now && fixedEnd <= now + EXPIRY_WARNING_MS) {
          const daysLeft = Math.max(1, Math.ceil((fixedEnd - now) / 86400000));
          return issueResult("pinterest", "expiring_soon", "database", {
            identifier: profile?.username ? `@${profile.username}` : stored.accountIdentifier || null,
            expiresAt: new Date(fixedEnd).toISOString(),
            daysLeft,
            detail: `Pinterest login expires in ${daysLeft} day${daysLeft === 1 ? "" : "s"}. Tap Reconnect soon so it never dies on a posting day.`,
          });
        }
        return issueResult("pinterest", "working", "database", {
          identifier: profile?.username ? `@${profile.username}` : stored.accountIdentifier || null,
          expiresAt: accessExp ? new Date(accessExp).toISOString() : null,
        });
      }
    } catch (error) {
      if (["trial", "app_access", "missing_permission", "environment_mismatch"].includes(error?.reasonCode)) {
        const failure = pinterestTenant.pinterestFailure(error);
        return issueResult("pinterest", failure.reasonCode === "trial" || failure.reasonCode === "app_access" ? "cannot_check" : failureKind(error), "database", { keySaved: true, detail: failure.detail, reasonCode: failure.reasonCode, fixUrl: failure.fixUrl });
      }
      return issueResult("pinterest", failureKind(error), "database", { keySaved: true });
    }
  }

  const saved = allowSharedSettings ? savedSettingsToken(platform, env) : null;
  if (saved) {
    if (!live) return issueResult(platform, "working", "settings", { detail: `${saved.keyName} is saved; run the live check to verify it.` });
    if (platform === "facebook") {
      const facebook = connectors?.facebook || new FacebookConnector();
      return connectorResult(platform, await facebook.testConnection({ env, fetchImpl }), "settings");
    }
    if (platform === "instagram") {
      const instagram = connectors?.instagram || new InstagramConnector();
      return connectorResult(platform, await instagram.testConnection({ env, fetchImpl }), "settings");
    }
    // Pinterest uses the same official account-profile read as its OAuth
    // status check. A saved static key takes precedence over a DB login.
    const fetcher = profileFetchers[platform];
    if (!fetcher) return issueResult(platform, "cannot_check", "settings", { detail: `A ${platform} key is saved, but no existing safe profile check is available.` });
    try {
      const profile = await fetcher(env[saved.keyName], fetchImpl);
      return { ...issueResult(platform, "working", "settings"), identifier: profile?.identifier || null };
    } catch (error) {
      return issueResult(platform, failureKind(error), "settings", { detail: expiredDetail(platform, error) });
    }
  }

  if (!userId) return issueResult(platform, "cannot_check", null, { detail: `Checker could not resolve the owner account needed to read the saved ${socialAuth.OAUTH_CONFIGS[platform]?.name || platform} login.` });
  const hasCredentialStore = Boolean(env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY && env.SECRET_KEY);
  if (!hasCredentialStore) return issueResult(platform, "cannot_check", null, { detail: `The encrypted account store is not configured, so Checker cannot verify the saved ${socialAuth.OAUTH_CONFIGS[platform]?.name || platform} login.` });

  let credentials;
  try {
    const reader = live && typeof credentialStore.getValidSocialMediaCredentials === "function"
      ? credentialStore.getValidSocialMediaCredentials
      : credentialStore.getSocialMediaCredentials;
    credentials = await reader(env, userId, platform);
  } catch {
    return issueResult(platform, "cannot_check", "database", { keySaved:false, detail: `Checker could not read the encrypted ${socialAuth.OAUTH_CONFIGS[platform]?.name || platform} login.` });
  }
  if (!credentials?.accessToken) return issueResult(platform, "not_connected", null);
  if (!live) {
    return { ...issueResult(platform, "working", "database"), identifier: credentials.accountIdentifier || null, connectedAt: credentials.storedAt || null, detail: `A saved ${socialAuth.OAUTH_CONFIGS[platform]?.name || platform} login is on file; run the live check to verify it.` };
  }

  const fetcher = profileFetchers[platform];
  if (typeof fetcher !== "function") return issueResult(platform, "cannot_check", "database", { keySaved:true, detail: `A ${socialAuth.OAUTH_CONFIGS[platform]?.name || platform} login is saved, but no safe profile check is available.` });
  let profile;
  try {
    profile = await fetcher(credentials.accessToken, fetchImpl);
  } catch (error) {
    const kind = failureKind(error);
    if (kind === "expired" && credentials.refreshToken && typeof refreshTokenFn === "function") {
      let refreshed;
      try {
        refreshed = await refreshTokenFn(platform, credentials.refreshToken);
      } catch {
        return issueResult(platform, "expired", "database");
      }
      if (refreshed?.accessToken) {
        const merged = {
          ...refreshed,
          refreshToken: refreshed.refreshToken || credentials.refreshToken || null,
          scopes: refreshed.scopes && refreshed.scopes.length ? refreshed.scopes : credentials.scopes || [],
          accountIdentifier: credentials.accountIdentifier || null,
          additionalData: credentials.additionalData || {},
        };
        if (typeof credentialStore.storeSocialMediaCredentials === "function") {
          try {
            await credentialStore.storeSocialMediaCredentials(env, userId, platform, merged);
          } catch {
            return issueResult(platform, "cannot_check", "database", {
              keySaved: true,
              detail: `Refreshed ${socialAuth.OAUTH_CONFIGS[platform]?.name || platform} login could not be saved safely; existing login was kept.`,
            });
          }
        }
        credentials = merged;
        try {
          profile = await fetcher(credentials.accessToken, fetchImpl);
        } catch (retryErr) {
          return issueResult(platform, failureKind(retryErr), "database", { detail: expiredDetail(platform, retryErr) });
        }
      } else {
        return issueResult(platform, "expired", "database", { detail: expiredDetail(platform, error) });
      }
    } else {
      return issueResult(platform, kind, "database", { detail: expiredDetail(platform, error) });
    }
  }

  const config = socialAuth.OAUTH_CONFIGS[platform];
  const requiredScopes = String(config?.scope || "").split(/[\s,]+/).filter(Boolean);
  const grantedScopes = Array.isArray(credentials.scopes) ? credentials.scopes : [];
  const missingScopes = grantedScopes.length ? requiredScopes.filter((scope) => !grantedScopes.includes(scope)) : [];
  if (missingScopes.length) {
    const label = config?.name || platform;
    return issueResult(platform, "missing_permission", "database", {
      detail: `${label} key works, but its saved permissions omit ${missingScopes.join(", ")}. Reconnect ${label} and approve those permissions.`,
      identifier: profile?.identifier || credentials.accountIdentifier || null,
      connectedAt: credentials.storedAt || null,
    });
  }
  const expiresAtNum = Number(credentials.expiresAt || 0);
  if (expiresAtNum > now && expiresAtNum <= now + EXPIRY_WARNING_MS && !credentials.refreshToken) {
    const daysLeft = Math.max(1, Math.ceil((expiresAtNum - now) / 86400000));
    return issueResult(platform, "expiring_soon", "database", {
      detail: `${config?.name || platform} login expires in ${daysLeft} day${daysLeft === 1 ? "" : "s"} and has no refresh token. Tap Reconnect soon.`,
      identifier: profile?.identifier || credentials.accountIdentifier || null,
      connectedAt: credentials.storedAt || null,
      expiresAt: new Date(expiresAtNum).toISOString(),
      daysLeft,
    });
  }
  return {
    ...issueResult(platform, "working", "database"),
    identifier: profile?.identifier || credentials.accountIdentifier || null,
    connectedAt: credentials.storedAt || null,
    ...(expiresAtNum ? { expiresAt: new Date(expiresAtNum).toISOString() } : {}),
  };
}

module.exports = { EXPIRY_WARNING_MS, savedSettingsToken, failureKind, checkSocialAccount };

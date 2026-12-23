// Tenant-scoped Pinterest OAuth and API helpers. Secrets and tokens stay server-side.
const crypto = require("node:crypto");
const { rest } = require("./supabaseRest");
const { encryptToken, decryptToken } = require("./tokenManager");

const CALLBACK_PATH = "/api/channels/pinterest/callback";
const REQUIRED_SCOPES = Object.freeze([
  "boards:read", "boards:write", "pins:read", "pins:write", "user_accounts:read",
]);
const STATE_TTL_SECONDS = 600;
const REFRESH_EARLY_WINDOW_MS = 3 * 86400000;

function pinterestEnvironment(value = process.env.PINTEREST_API_ENV) {
  const mode = String(value || "trial").trim().toLowerCase();
  if (mode === "trial" || mode === "sandbox") {
    return { mode: "trial", apiBase: "https://api-sandbox.pinterest.com/v5", tokenUrl: "https://api-sandbox.pinterest.com/v5/oauth/token" };
  }
  if (mode === "standard" || mode === "production" || mode === "prod") {
    return { mode: "standard", apiBase: "https://api.pinterest.com/v5", tokenUrl: "https://api.pinterest.com/v5/oauth/token" };
  }
  throw new Error("PINTEREST_API_ENV must be trial or standard.");
}

function pinterestRedirectUri(req, env = process.env) {
  const host = String(req?.headers?.host || "").toLowerCase();
  if (host === "localhost:3001" || host === "127.0.0.1:3001") {
    return `http://${host}${CALLBACK_PATH}`;
  }
  const configured = env.NEXT_PUBLIC_BASE_URL || env.APP_URL || env.VERCEL_PROJECT_PRODUCTION_URL || "https://nextjs-boilerplate-massgains1731-3174s-projects.vercel.app";
  if (!configured) throw new Error("Set APP_URL or NEXT_PUBLIC_BASE_URL to the canonical live Vercel origin before connecting Pinterest.");
  const origin = /^https?:\/\//i.test(configured) ? new URL(configured).origin : `https://${configured}`;
  const parsed = new URL(origin);
  if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.pathname !== "/") {
    throw new Error("The configured Pinterest production app URL must be an HTTPS origin without a path.");
  }
  return `${parsed.origin}${CALLBACK_PATH}`;
}

function pinterestAppId(env = process.env) {
  return String(env.PINTEREST_APP_ID || env.PINTEREST_CLIENT_ID || "").trim();
}
function pinterestAppSecret(env = process.env) {
  return String(env.PINTEREST_APP_SECRET || env.PINTEREST_CLIENT_SECRET || "").trim();
}
function pinterestAuthorizationUrl({ state, redirectUri, appId = pinterestAppId() }) {
  if (!appId) throw new Error("Pinterest app is not configured: set PINTEREST_APP_ID and PINTEREST_APP_SECRET server-side.");
  const params = new URLSearchParams({
    client_id: appId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: REQUIRED_SCOPES.join(","),
    state,
  });
  return `https://www.pinterest.com/oauth/?${params.toString()}`;
}

function normalizeScopes(value) {
  if (Array.isArray(value)) return value.flatMap((scope) => String(scope).split(/[\s,]+/)).filter(Boolean);
  return String(value || "").split(/[\s,]+/).filter(Boolean);
}
function missingPinterestScopes(value) {
  const granted = new Set(normalizeScopes(value));
  return REQUIRED_SCOPES.filter((scope) => !granted.has(scope));
}
function appBasicAuth(env = process.env) {
  const id = pinterestAppId(env);
  const secret = pinterestAppSecret(env);
  if (!id || !secret) throw new Error("Pinterest app is not configured: set PINTEREST_APP_ID and PINTEREST_APP_SECRET server-side.");
  return `Basic ${Buffer.from(`${id}:${secret}`).toString("base64")}`;
}

async function exchangePinterestCode(code, redirectUri, environment = pinterestEnvironment(), { env = process.env, fetchImpl = fetch } = {}) {
  const response = await fetchImpl(environment.tokenUrl, {
    method: "POST",
    headers: { Authorization: appBasicAuth(env), "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: redirectUri, continuous_refresh: "true" }),
    signal: AbortSignal.timeout(15_000),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.message || data.error_description || data.error || `Pinterest token exchange failed (HTTP ${response.status}).`);
  if (!data.access_token) throw new Error("Pinterest token exchange returned no access token.");
  const missing = missingPinterestScopes(data.scope || data.scopes);
  if (missing.length) throw new Error(`Pinterest did not grant required scopes: ${missing.join(", ")}. Reconnect and approve all requested access.`);
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token || null,
    expiresAt: Date.now() + Number(data.expires_in || 0) * 1000,
    refreshTokenExpiresAt: data.refresh_token_expires_in ? Date.now() + Number(data.refresh_token_expires_in) * 1000 : null,
    scopes: normalizeScopes(data.scope || data.scopes),
    apiEnvironment: environment.mode,
  };
}

function tenantFilter(tenantId) {
  if (!tenantId || typeof tenantId !== "string") throw new Error("Pinterest connection requires a tenant.");
  return encodeURIComponent(tenantId);
}
function envForSecrets(env) {
  if (!env.SECRET_KEY) throw new Error("SECRET_KEY is required to encrypt Pinterest credentials.");
  return env;
}

async function storePinterestState(state, { userId, tenantId, redirectUri, apiEnvironment }, env = process.env) {
  if (!state || !userId || !tenantId || !redirectUri) throw new Error("Pinterest OAuth state is incomplete.");
  await rest(env, "POST", "/oauth_states", {
    state,
    platform: "pinterest",
    user_id: userId,
    tenant_id: tenantId,
    redirect_uri: redirectUri,
    api_environment: apiEnvironment,
    expires_at: new Date(Date.now() + STATE_TTL_SECONDS * 1000).toISOString(),
  });
}

// Atomic DELETE both checks and consumes the state, so a callback replay or
// racing callback cannot exchange the same authorization code twice.
async function consumePinterestState(state, env = process.env, now = Date.now()) {
  if (!state || typeof state !== "string") throw new Error("Missing Pinterest OAuth state.");
  const nowIso = new Date(now).toISOString();
  const rows = await rest(env, "DELETE", `/oauth_states?state=eq.${encodeURIComponent(state)}&platform=eq.pinterest&expires_at=gt.${encodeURIComponent(nowIso)}&select=*`, null, { Prefer: "return=representation" });
  const row = Array.isArray(rows) ? rows[0] : null;
  if (!row || !row.user_id || !row.tenant_id || !row.redirect_uri) throw new Error("Invalid, expired, or already-used Pinterest OAuth state.");
  return row;
}

async function storePinterestCredentials(tenantId, userId, credentials, env = process.env) {
  tenantFilter(tenantId);
  envForSecrets(env);
  if (!credentials?.accessToken) throw new Error("Pinterest access token is required.");
  const encrypted = encryptToken(JSON.stringify(credentials), env.SECRET_KEY);
  const payload = {
    tenant_id: tenantId,
    connected_by: userId,
    encrypted_credentials: encrypted,
    account_identifier: credentials.accountIdentifier || null,
    scopes: normalizeScopes(credentials.scopes).join(","),
    expires_at: credentials.expiresAt ? new Date(credentials.expiresAt).toISOString() : null,
    api_environment: credentials.apiEnvironment || pinterestEnvironment(env.PINTEREST_API_ENV).mode,
    updated_at: new Date().toISOString(),
  };
  const rows = await rest(env, "POST", "/pinterest_connections?on_conflict=tenant_id", payload, { Prefer: "resolution=merge-duplicates,return=representation" });
  return Array.isArray(rows) ? rows[0] : rows;
}

async function getPinterestCredentials(tenantId, env = process.env) {
  const t = tenantFilter(tenantId);
  envForSecrets(env);
  const rows = await rest(env, "GET", `/pinterest_connections?tenant_id=eq.${t}&select=*&limit=1`);
  if (!rows?.length) return null;
  let credentials;
  try { credentials = JSON.parse(decryptToken(rows[0].encrypted_credentials, env.SECRET_KEY)); }
  catch { throw new Error("Pinterest credentials could not be decrypted; reconnect the account."); }
  return { ...credentials, accountIdentifier: rows[0].account_identifier, scopes: normalizeScopes(rows[0].scopes), apiEnvironment: rows[0].api_environment, connectedBy: rows[0].connected_by };
}

async function refreshPinterestCredentialsIfNeeded(tenantId, { env = process.env, fetchImpl = fetch, now = Date.now() } = {}) {
  const credentials = await getPinterestCredentials(tenantId, env);
  if (!credentials) return null;
  const activeEnvironment = pinterestEnvironment(env.PINTEREST_API_ENV);
  if (credentials.apiEnvironment !== activeEnvironment.mode) {
    throw new Error(`Pinterest is connected to ${credentials.apiEnvironment} but PINTEREST_API_ENV is ${activeEnvironment.mode}. Reconnect Pinterest to issue a matching token.`);
  }
  const accessExpiresAt = Number(credentials.expiresAt || 0);
  const refreshExpiresAt = Number(credentials.refreshTokenExpiresAt || 0);
  const accessNeedsRefresh = accessExpiresAt > 0 && accessExpiresAt <= now + REFRESH_EARLY_WINDOW_MS;
  const refreshNeedsRefresh = refreshExpiresAt > 0 && refreshExpiresAt <= now + REFRESH_EARLY_WINDOW_MS;
  if (!accessNeedsRefresh && !refreshNeedsRefresh) return credentials;
  if (!credentials.refreshToken) throw new Error("Pinterest access token is expiring and has no refresh token. Reconnect Pinterest.");
  const response = await fetchImpl(activeEnvironment.tokenUrl, {
    method: "POST",
    headers: { Authorization: appBasicAuth(env), "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: credentials.refreshToken, continuous_refresh: "true" }),
    signal: AbortSignal.timeout(15_000),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.access_token) throw new Error(data.message || data.error_description || data.error || `Pinterest token refresh failed (HTTP ${response.status}). Reconnect Pinterest if the refresh token was revoked.`);
  const updated = {
    ...credentials,
    accessToken: data.access_token,
    refreshToken: data.refresh_token || credentials.refreshToken,
    expiresAt: now + Number(data.expires_in || 0) * 1000,
    refreshTokenExpiresAt: data.refresh_token_expires_in ? now + Number(data.refresh_token_expires_in) * 1000 : credentials.refreshTokenExpiresAt,
    scopes: normalizeScopes(data.scope || data.scopes || credentials.scopes),
    apiEnvironment: activeEnvironment.mode,
  };
  await storePinterestCredentials(tenantId, credentials.connectedBy, updated, env);
  return updated;
}

async function deletePinterestCredentials(tenantId, env = process.env) {
  const t = tenantFilter(tenantId);
  return rest(env, "DELETE", `/pinterest_connections?tenant_id=eq.${t}`);
}

async function pinterestProfile(accessToken, environment = pinterestEnvironment(), { fetchImpl = fetch } = {}) {
  const response = await fetchImpl(`${environment.apiBase}/user_account`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(10_000),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.message || `Pinterest profile check failed (HTTP ${response.status}).`);
  return { username: data.username || null, id: data.id || null };
}

/**
 * Resolves the active Pinterest token and board ID:
 * 1. Tenant encrypted credential store (`pinterest_connections`), refreshed early when needed.
 * 2. Fallback to env (`PINTEREST_ACCESS_TOKEN` or legacy `PINTEREST_TOKEN`) and `PINTEREST_BOARD_ID`.
 */
async function resolvePinterestCredentials(tenantId, { env = process.env, fetchImpl = fetch, now = Date.now() } = {}) {
  const effectiveTenant = tenantId || env.PLATFORM_OWNER_TENANT_ID || null;
  if (effectiveTenant && env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY && env.SECRET_KEY) {
    const stored = await refreshPinterestCredentialsIfNeeded(effectiveTenant, { env, fetchImpl, now });
    if (stored?.accessToken) {
      return {
        ...stored,
        boardId: stored.selectedBoardId || env.PINTEREST_BOARD_ID || null,
        boardName: stored.selectedBoardName || null,
        source: "store",
      };
    }
  }
  const envToken = String(env.PINTEREST_ACCESS_TOKEN || env.PINTEREST_TOKEN || "").trim();
  if (envToken) {
    return {
      accessToken: envToken,
      refreshToken: null,
      boardId: String(env.PINTEREST_BOARD_ID || "").trim() || null,
      boardName: null,
      source: "env",
      envKey: env.PINTEREST_ACCESS_TOKEN ? "PINTEREST_ACCESS_TOKEN" : "PINTEREST_TOKEN",
    };
  }
  return null;
}

module.exports = {
  CALLBACK_PATH, REQUIRED_SCOPES, STATE_TTL_SECONDS, REFRESH_EARLY_WINDOW_MS,
  pinterestAppId, pinterestAppSecret, pinterestEnvironment,
  pinterestRedirectUri, pinterestAuthorizationUrl, normalizeScopes, missingPinterestScopes,
  storePinterestState, consumePinterestState, exchangePinterestCode,
  storePinterestCredentials, getPinterestCredentials, refreshPinterestCredentialsIfNeeded,
  resolvePinterestCredentials, deletePinterestCredentials, pinterestProfile,
};

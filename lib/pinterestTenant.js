// Tenant-scoped Pinterest OAuth and API helpers. Secrets and tokens stay server-side.
const crypto = require("node:crypto");
const { rest } = require("./supabaseRest");
const { encryptToken, decryptToken } = require("./tokenManager");

const CALLBACK_PATH = "/api/channels/pinterest/callback";
const REQUIRED_SCOPES = Object.freeze(["boards:read", "pins:read", "pins:write"]);
const BOARD_WRITE_SCOPE = "boards:write";
const PROFILE_SCOPE = "user_accounts:read";
const APP_REVIEW_URL = "https://developers.pinterest.com/apps/";
const CONNECT_URL = "/connected-accounts?connect=pinterest";
const BOARD_WRITE_URL = `${CONNECT_URL}&boardsWrite=1`;
const STATE_TTL_SECONDS = 600;
const REFRESH_EARLY_WINDOW_MS = 3 * 86400000;
const ACCESS_TTL_SECONDS = 30 * 86400;
const REFRESH_TTL_SECONDS = 365 * 86400;
const TRIAL_MESSAGE = "Pinterest is still in Trial (sandbox) or the app has not been approved. Real account boards are not available here. Open the Pinterest developer app, request Standard access and approval for boards:read, pins:read and pins:write, then reconnect Pinterest.";

function pinterestEnvironment(value = process.env.PINTEREST_API_ENV) {
  const mode = String(value || "standard").trim().toLowerCase();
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
  const local = /^(localhost|127\.0\.0\.1)(?::\d{2,5})?$/.test(host) ? host : null;
  const explicit = env.PINTEREST_REDIRECT_URI;
  if (explicit) {
    const parsed = new URL(explicit);
    const localhost = /^(localhost|127\.0\.0\.1)(?::\d{2,5})?$/.test(parsed.host);
    if (parsed.pathname !== CALLBACK_PATH || parsed.search || parsed.hash || parsed.username || parsed.password || (parsed.protocol !== "https:" && !(localhost && parsed.protocol === "http:"))) {
      throw new Error("PINTEREST_REDIRECT_URI must be the exact registered Pinterest callback URL.");
    }
    return parsed.toString();
  }
  if (local) return `http://${local}${CALLBACK_PATH}`;
  const configured = env.NEXT_PUBLIC_BASE_URL || env.APP_URL || env.VERCEL_PROJECT_PRODUCTION_URL;
  const requestHost = String(req?.headers?.["x-forwarded-host"] || host).split(",")[0].trim();
  const origin = configured || (requestHost ? `https://${requestHost}` : "");
  if (!origin) throw new Error("Set APP_URL or NEXT_PUBLIC_BASE_URL to the canonical live origin before connecting Pinterest.");
  const parsed = new URL(/^https?:\/\//i.test(origin) ? origin : `https://${origin}`);
  if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.pathname !== "/" || parsed.search || parsed.hash) {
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
function pinterestScopes(boardsWrite = false) {
  return boardsWrite ? [...REQUIRED_SCOPES, BOARD_WRITE_SCOPE, PROFILE_SCOPE] : [...REQUIRED_SCOPES];
}
function pinterestState(boardsWrite = false) {
  const state = crypto.randomBytes(32).toString("hex");
  return boardsWrite ? `${state}.boards-write` : state;
}
function pinterestRequestedScopes(state) {
  return pinterestScopes(typeof state === "string" && state.endsWith(".boards-write"));
}
function pinterestAuthorizationUrl({ state, redirectUri, appId = pinterestAppId(), scopes = pinterestRequestedScopes(state) }) {
  if (!appId) throw new Error("Pinterest app is not configured: set PINTEREST_APP_ID and PINTEREST_APP_SECRET server-side.");
  const params = new URLSearchParams({
    client_id: appId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: [...new Set([...REQUIRED_SCOPES, ...normalizeScopes(scopes)])].join(","),
    state,
  });
  return `https://www.pinterest.com/oauth/?${params.toString()}`;
}

function normalizeScopes(value) {
  if (Array.isArray(value)) return [...new Set(value.flatMap((scope) => String(scope).split(/[\s,]+/)).filter(Boolean))];
  return [...new Set(String(value || "").split(/[\s,]+/).filter(Boolean))];
}
function missingPinterestScopes(value, required = REQUIRED_SCOPES) {
  const granted = new Set(normalizeScopes(value));
  return required.filter((scope) => !granted.has(scope));
}

function trialWarning() {
  return { reasonCode: "trial", detail: TRIAL_MESSAGE, fixUrl: APP_REVIEW_URL };
}

/** Provider replies are untrusted; never copy their raw text to a log or to the browser. */
function pinterestProviderError(status, data, fallback = "Pinterest could not complete that request. Try again.", context = "") {
  const values = [data?.error, data?.error_description, data?.message, data?.code, data?.error?.message, data?.error?.code];
  const text = values.filter((value) => typeof value === "string" || typeof value === "number").join(" ");
  const trial = /trial|sandbox|unapproved|not approved|not yet approved|pending (?:app )?(?:approval|review)|(?:app|application|developer).{0,35}(?:review|approval)|(?:review|approval).{0,35}(?:app|application)|standard access|not authorized for (?:this|the) (?:app|scope)|scope.{0,35}(?:not approved|unapproved)|invalid_scope/i.test(text);
  if (trial) return Object.assign(new Error(TRIAL_MESSAGE), { statusCode: 403, reasonCode: "trial", fixUrl: APP_REVIEW_URL });
  if (status === 401 || /invalid_grant|invalid_token|expired|revoked/i.test(text)) {
    return Object.assign(new Error("Pinterest refused the saved login. Reconnect Pinterest and approve the permissions it asks for."), { statusCode: 401, reasonCode: "expired", fixUrl: CONNECT_URL });
  }
  if (status === 403 || /insufficient_scope|missing_scope|forbidden|unauthorized_client|invalid_client/i.test(text)) {
    if (context === "boards-write") return Object.assign(new Error("Pinterest did not grant permission to create boards. Reconnect and approve board creation."), { statusCode: 403, reasonCode: "missing_board_write", fixUrl: BOARD_WRITE_URL });
    if (context === "oauth" && /unauthorized_client|invalid_client/i.test(text)) return Object.assign(new Error("Pinterest did not accept the app sign-in. Check the app keys and registered callback URL; if the app is still in Trial or unapproved, request Standard access."), { statusCode: 403, reasonCode: "app_access", fixUrl: APP_REVIEW_URL });
    return Object.assign(new Error("Pinterest did not allow this account to read boards. Reconnect and approve boards:read; if the app is still in Trial or unapproved, request Standard access."), { statusCode: 403, reasonCode: "missing_permission", fixUrl: APP_REVIEW_URL });
  }
  if (status === 404) return Object.assign(new Error("That Pinterest board could not be found for this account. Choose another board."), { statusCode: 404, reasonCode: "invalid_board" });
  if (status === 429 || status >= 500 || /rate.?limit|temporar|unavailable/i.test(text)) {
    return Object.assign(new Error("Pinterest could not be reached just now. Try again shortly; the saved login was not removed."), { statusCode: 503, reasonCode: "unreachable" });
  }
  return Object.assign(new Error(fallback), { statusCode: status || 502, reasonCode: "request_failed" });
}

function pinterestFailure(error, fallback = "Pinterest could not complete that request. Try again.") {
  if (error?.reasonCode && error?.fixUrl) return { reasonCode: error.reasonCode, detail: error.message, fixUrl: error.fixUrl, statusCode: error.statusCode || 502 };
  if (error?.reasonCode) return { reasonCode: error.reasonCode, detail: error.message, statusCode: error.statusCode || 502 };
  if (/timeout|network|socket|ECONN|fetch failed|aborted/i.test(String(error?.message || ""))) return { reasonCode: "unreachable", detail: "Pinterest could not be reached just now. Try again shortly; the saved login was not removed.", statusCode: 503 };
  return { reasonCode: "request_failed", detail: fallback, statusCode: 502 };
}
function appBasicAuth(env = process.env) {
  const id = pinterestAppId(env);
  const secret = pinterestAppSecret(env);
  if (!id || !secret) throw new Error("Pinterest app is not configured: set PINTEREST_APP_ID and PINTEREST_APP_SECRET server-side.");
  return `Basic ${Buffer.from(`${id}:${secret}`).toString("base64")}`;
}

async function exchangePinterestCode(code, redirectUri, environment = pinterestEnvironment(), { env = process.env, fetchImpl = fetch, now = Date.now(), requestedScopes = REQUIRED_SCOPES } = {}) {
  const response = await fetchImpl(environment.tokenUrl, {
    method: "POST",
    headers: { Authorization: appBasicAuth(env), "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: redirectUri, continuous_refresh: "true" }),
    signal: AbortSignal.timeout(15_000),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw pinterestProviderError(response.status, data, "Pinterest did not finish sign-in. Check the registered callback URL and try Connect again.", "oauth");
  if (!data.access_token) throw Object.assign(new Error("Pinterest did not return an access token. Try Connect again."), { reasonCode: "token_missing", fixUrl: CONNECT_URL });
  const reported = data.scope || data.scopes;
  const scopes = reported ? normalizeScopes(reported) : normalizeScopes(requestedScopes);
  const missing = missingPinterestScopes(scopes, requestedScopes);
  if (missing.length) throw Object.assign(new Error(`Pinterest did not grant required scopes: ${missing.join(", ")}. Reconnect and approve all requested access; if the app is still in Trial or unapproved, request Standard access.`), { statusCode: 403, reasonCode: "missing_permission", fixUrl: missing.includes(BOARD_WRITE_SCOPE) ? BOARD_WRITE_URL : APP_REVIEW_URL });
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token || null,
    expiresAt: now + (Number(data.expires_in) > 0 ? Number(data.expires_in) : ACCESS_TTL_SECONDS) * 1000,
    refreshTokenExpiresAt: data.refresh_token ? now + (Number(data.refresh_token_expires_in) > 0 ? Number(data.refresh_token_expires_in) : REFRESH_TTL_SECONDS) * 1000 : null,
    scopes,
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
  const recorded = Date.parse(rows[0].updated_at || rows[0].connected_at || "");
  const baseTime = Number.isFinite(recorded) ? recorded : Date.now();
  const rowExpiry = Date.parse(rows[0].expires_at || "");
  return {
    ...credentials,
    expiresAt: Number(credentials.expiresAt) > 0 ? Number(credentials.expiresAt) : Number.isFinite(rowExpiry) ? rowExpiry : baseTime + ACCESS_TTL_SECONDS * 1000,
    refreshTokenExpiresAt: credentials.refreshToken ? (Number(credentials.refreshTokenExpiresAt) > 0 ? Number(credentials.refreshTokenExpiresAt) : baseTime + REFRESH_TTL_SECONDS * 1000) : null,
    accountIdentifier: rows[0].account_identifier || credentials.accountIdentifier || null,
    scopes: normalizeScopes(rows[0].scopes || credentials.scopes), apiEnvironment: rows[0].api_environment || credentials.apiEnvironment, connectedBy: rows[0].connected_by,
  };
}

async function refreshPinterestCredentialsIfNeeded(tenantId, { env = process.env, fetchImpl = fetch, now = Date.now() } = {}) {
  const credentials = await getPinterestCredentials(tenantId, env);
  if (!credentials) return null;
  const activeEnvironment = pinterestEnvironment(env.PINTEREST_API_ENV);
  if (credentials.apiEnvironment && credentials.apiEnvironment !== activeEnvironment.mode) {
    throw Object.assign(new Error(`Pinterest is connected to ${credentials.apiEnvironment} but PINTEREST_API_ENV is ${activeEnvironment.mode}. Reconnect Pinterest to issue a matching token.`), { statusCode: 409, reasonCode: credentials.apiEnvironment === "trial" ? "trial" : "environment_mismatch", fixUrl: credentials.apiEnvironment === "trial" ? APP_REVIEW_URL : CONNECT_URL });
  }
  const accessExpiresAt = Number(credentials.expiresAt || 0);
  const refreshExpiresAt = Number(credentials.refreshTokenExpiresAt || 0);
  const accessNeedsRefresh = accessExpiresAt > 0 && accessExpiresAt <= now + REFRESH_EARLY_WINDOW_MS;
  const refreshNeedsRefresh = refreshExpiresAt > 0 && refreshExpiresAt <= now + REFRESH_EARLY_WINDOW_MS;
  if (!accessNeedsRefresh && !refreshNeedsRefresh) return credentials;
  if (!credentials.refreshToken) throw Object.assign(new Error("Pinterest access token is expiring and has no refresh token. Reconnect Pinterest."), { statusCode: 401, reasonCode: "expired", fixUrl: CONNECT_URL });
  const response = await fetchImpl(activeEnvironment.tokenUrl, {
    method: "POST",
    headers: { Authorization: appBasicAuth(env), "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: credentials.refreshToken, continuous_refresh: "true" }),
    signal: AbortSignal.timeout(15_000),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw pinterestProviderError(response.status, data, "Pinterest could not refresh this login. Try again shortly; the saved login was not removed.");
  if (!data.access_token) throw Object.assign(new Error("Pinterest did not return a refreshed access token. Try again shortly."), { statusCode: 502, reasonCode: "request_failed" });
  const rotated = Boolean(data.refresh_token && data.refresh_token !== credentials.refreshToken);
  const updated = {
    ...credentials,
    accessToken: data.access_token,
    refreshToken: data.refresh_token || credentials.refreshToken,
    expiresAt: now + (Number(data.expires_in) > 0 ? Number(data.expires_in) : ACCESS_TTL_SECONDS) * 1000,
    refreshTokenExpiresAt: Number(data.refresh_token_expires_in) > 0 ? now + Number(data.refresh_token_expires_in) * 1000 : (rotated || !credentials.refreshTokenExpiresAt ? now + REFRESH_TTL_SECONDS * 1000 : credentials.refreshTokenExpiresAt),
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

function pinterestAccountPath(scopes) {
  const known = normalizeScopes(scopes);
  // The three sign-in scopes do not include user_accounts:read. A board read
  // is still an authenticated, read-only proof and can supply the owner handle.
  return known.includes(PROFILE_SCOPE) ? "/user_account" : "/boards?page_size=1";
}

function pinterestAccountIdentifier(data) {
  const owner = data?.owner || data?.items?.[0]?.owner || data?.data?.[0]?.owner || null;
  const username = data?.username || owner?.username || null;
  return username ? String(username) : null;
}

async function pinterestProfile(accessToken, environment = pinterestEnvironment(), { fetchImpl = fetch, scopes = null } = {}) {
  const path = pinterestAccountPath(scopes);
  const response = await fetchImpl(`${environment.apiBase}${path}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(10_000),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw pinterestProviderError(response.status, data, "Pinterest could not verify this login. Try again shortly.");
  return { username: pinterestAccountIdentifier(data), id: data.id || null };
}

function boardSummary(board) {
  if (!board?.id) return null;
  return { id: String(board.id), name: typeof board.name === "string" ? board.name : String(board.id), description: typeof board.description === "string" ? board.description : "", privacy: typeof board.privacy === "string" ? board.privacy : "PUBLIC" };
}

async function pinterestRequest(url, { fetchImpl = fetch, context, ...options } = {}) {
  const response = await fetchImpl(url, { ...options, signal: AbortSignal.timeout(15_000) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw pinterestProviderError(response.status, data, "Pinterest could not read that board. Try again shortly.", context);
  return data;
}

async function listPinterestBoards(tenantId, { env = process.env, fetchImpl = fetch, now = Date.now() } = {}) {
  const credentials = await refreshPinterestCredentialsIfNeeded(tenantId, { env, fetchImpl, now });
  if (!credentials?.accessToken) return { connected: false, boards: [], selectedBoardId: null, selectedBoardName: null, error: "Connect Pinterest before managing boards.", reasonCode: "not_connected", fixUrl: CONNECT_URL };
  const base = pinterestEnvironment(credentials.apiEnvironment || env.PINTEREST_API_ENV).apiBase;
  const headers = { Authorization: `Bearer ${credentials.accessToken}`, "Content-Type": "application/json" };
  const boards = new Map();
  let bookmark = "";
  const visited = new Set();
  for (let page = 0; page < 50; page += 1) {
    if (bookmark && visited.has(bookmark)) break;
    if (bookmark) visited.add(bookmark);
    const query = new URLSearchParams({ page_size: "100" });
    if (bookmark) query.set("bookmark", bookmark);
    const data = await pinterestRequest(`${base}/boards?${query}`, { fetchImpl, headers });
    for (const raw of Array.isArray(data.items) ? data.items : Array.isArray(data.data) ? data.data : []) {
      const board = boardSummary(raw);
      if (board && !boards.has(board.id)) boards.set(board.id, board);
    }
    bookmark = typeof data.bookmark === "string" && data.bookmark ? data.bookmark : "";
    if (!bookmark) break;
  }
  const selected = boards.get(credentials.selectedBoardId);
  return { connected: true, boards: [...boards.values()], selectedBoardId: credentials.selectedBoardId || null, selectedBoardName: selected?.name || credentials.selectedBoardName || null };
}

async function selectPinterestBoard(tenantId, boardId, { env = process.env, fetchImpl = fetch, now = Date.now(), userId = null } = {}) {
  const id = typeof boardId === "string" ? boardId.trim() : "";
  if (!id || id.length > 200) return { ok: false, error: "Choose a Pinterest board first.", reasonCode: "invalid_board" };
  const credentials = await refreshPinterestCredentialsIfNeeded(tenantId, { env, fetchImpl, now });
  if (!credentials?.accessToken) return { ok: false, error: "Connect Pinterest before managing boards.", reasonCode: "not_connected", fixUrl: CONNECT_URL };
  const base = pinterestEnvironment(credentials.apiEnvironment || env.PINTEREST_API_ENV).apiBase;
  const data = await pinterestRequest(`${base}/boards/${encodeURIComponent(id)}`, { fetchImpl, headers: { Authorization: `Bearer ${credentials.accessToken}`, "Content-Type": "application/json" } });
  if (!data.id || String(data.id) !== id) return { ok: false, error: "That board could not be verified for this account.", reasonCode: "invalid_board" };
  // The GET can take time; re-read before saving so a concurrent token rotation is not overwritten.
  const latest = await getPinterestCredentials(tenantId, env);
  if (!latest?.accessToken) return { ok: false, error: "Connect Pinterest before managing boards.", reasonCode: "not_connected", fixUrl: CONNECT_URL };
  const board = boardSummary(data);
  const updated = { ...latest, selectedBoardId: id, selectedBoardName: board?.name || null };
  await storePinterestCredentials(tenantId, latest.connectedBy || userId, updated, env);
  return { ok: true, selectedBoardId: id, boardName: updated.selectedBoardName };
}

async function createPinterestBoard(tenantId, { name, description = "" }, { env = process.env, fetchImpl = fetch, now = Date.now() } = {}) {
  const clean = typeof name === "string" ? name.trim() : "";
  if (!clean || clean.length > 50) return { ok: false, error: "Board name must be 1–50 characters.", reasonCode: "invalid_board" };
  const credentials = await refreshPinterestCredentialsIfNeeded(tenantId, { env, fetchImpl, now });
  if (!credentials?.accessToken) return { ok: false, error: "Connect Pinterest before managing boards.", reasonCode: "not_connected", fixUrl: CONNECT_URL };
  if (credentials.scopes?.length && !credentials.scopes.includes(BOARD_WRITE_SCOPE)) return { ok: false, error: "Pinterest did not grant permission to create boards. Reconnect and approve board creation.", reasonCode: "missing_board_write", fixUrl: BOARD_WRITE_URL };
  const base = pinterestEnvironment(credentials.apiEnvironment || env.PINTEREST_API_ENV).apiBase;
  const data = await pinterestRequest(`${base}/boards`, { fetchImpl, method: "POST", headers: { Authorization: `Bearer ${credentials.accessToken}`, "Content-Type": "application/json" }, body: JSON.stringify({ name: clean, description: String(description || "").trim().slice(0, 500), privacy: "PUBLIC" }), context: "boards-write" });
  const board = boardSummary(data);
  if (!board) return { ok: false, error: "Pinterest did not return the new board. Try again shortly.", reasonCode: "request_failed" };
  return { ok: true, board };
}

/**
 * Resolves the active Pinterest token and board ID. The legacy env board is
 * only for a legacy env token — never for an OAuth login without a picked board.
 */
async function resolvePinterestCredentials(tenantId, { env = process.env, fetchImpl = fetch, now = Date.now() } = {}) {
  const effectiveTenant = tenantId || env.PLATFORM_OWNER_TENANT_ID || null;
  if (effectiveTenant && env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY && env.SECRET_KEY) {
    const stored = await refreshPinterestCredentialsIfNeeded(effectiveTenant, { env, fetchImpl, now });
    if (stored?.accessToken) {
      return {
        ...stored,
        boardId: stored.selectedBoardId || null,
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

async function getPinterestConnectionStatus(tenantId, { env = process.env, fetchImpl = fetch, now = Date.now(), allowEnv = false } = {}) {
  const configured = Boolean(pinterestAppId(env) && pinterestAppSecret(env));
  const mode = pinterestEnvironment(env.PINTEREST_API_ENV).mode;
  const warning = mode === "trial" ? trialWarning() : null;
  const base = { ok: true, configured, connected: false, accountIdentifier: null, selectedBoardId: null, selectedBoardName: null, apiEnvironment: mode, ...(warning ? { warning } : {}) };
  if (mode === "trial") return { ...base, live: { status: "configuration_required", detail: TRIAL_MESSAGE }, reasonCode: "trial", fixUrl: APP_REVIEW_URL };
  const hasStore = Boolean(tenantId && env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY && env.SECRET_KEY);
  const legacyToken = allowEnv ? String(env.PINTEREST_ACCESS_TOKEN || env.PINTEREST_TOKEN || "").trim() : "";
  const appMissing = { ...base, reasonCode: "app_not_configured", fixUrl: APP_REVIEW_URL, live: { status: "configuration_required", detail: "Pinterest sign-in is not configured yet. Add the Pinterest app ID and secret in the server settings, then reconnect." } };
  if (!hasStore && !legacyToken && !configured) return appMissing;
  let stored = null;
  if (hasStore) {
    try { stored = await getPinterestCredentials(tenantId, env); }
    catch { return !configured && !legacyToken ? appMissing : { ...base, live: { status: "configuration_required", detail: "The Pinterest connection store could not be read. Try again shortly." } }; }
  }
  if (!stored) {
    const token = legacyToken;
    if (!token) return configured ? (hasStore ? base : { ...base, live: { status: "configuration_required", detail: "The Pinterest connection store is not configured. Check the server settings, then try again." } }) : appMissing;
    try {
      const profile = await pinterestProfile(token, pinterestEnvironment(env.PINTEREST_API_ENV), { fetchImpl });
      return { ...base, connected: true, source: "env", accountIdentifier: profile.username ? `@${profile.username}` : null, selectedBoardId: String(env.PINTEREST_BOARD_ID || "").trim() || null, autoRefresh: false, live: { status: "connected", detail: "A legacy Pinterest token is saved. Reconnect with Pinterest sign-in so Boss Listers can refresh it and you can pick a board." } };
    } catch (error) {
      const failure = pinterestFailure(error, "The saved Pinterest token could not be verified. Reconnect with Pinterest sign-in.");
      return { ...base, connected: true, source: "env", selectedBoardId: String(env.PINTEREST_BOARD_ID || "").trim() || null, autoRefresh: false, reasonCode: failure.reasonCode, fixUrl: failure.fixUrl || CONNECT_URL, live: { status: failure.reasonCode === "expired" ? "expired" : "configuration_required", detail: failure.detail } };
    }
  }
  const savedBase = { ...base, connected: true, source: "store", accountIdentifier: stored.accountIdentifier || null, selectedBoardId: stored.selectedBoardId || null, selectedBoardName: stored.selectedBoardName || null, scopes: stored.scopes || [], autoRefresh: Boolean(stored.refreshToken) };
  try {
    const credentials = await refreshPinterestCredentialsIfNeeded(tenantId, { env, fetchImpl, now });
    const profile = await pinterestProfile(credentials.accessToken, pinterestEnvironment(credentials.apiEnvironment || env.PINTEREST_API_ENV), { fetchImpl, scopes: credentials.scopes });
    const accessExp = Number(credentials.expiresAt || 0);
    const refreshExp = Number(credentials.refreshTokenExpiresAt || 0);
    const expiringAt = refreshExp > 0 ? refreshExp : (!credentials.refreshToken && accessExp > 0 ? accessExp : 0);
    const expiringSoon = expiringAt > now && expiringAt <= now + REFRESH_EARLY_WINDOW_MS;
    const daysLeft = expiringSoon ? Math.max(1, Math.ceil((expiringAt - now) / 86400000)) : null;
    const identifier = profile.username ? `@${profile.username}` : stored.accountIdentifier || null;
    return {
      ...savedBase, accountIdentifier: identifier, selectedBoardId: credentials.selectedBoardId || null, selectedBoardName: credentials.selectedBoardName || null,
      apiEnvironment: credentials.apiEnvironment || mode, scopes: credentials.scopes || [], autoRefresh: Boolean(credentials.refreshToken), expiresAt: accessExp ? new Date(accessExp).toISOString() : null,
      refreshTokenExpiresAt: refreshExp ? new Date(refreshExp).toISOString() : null, expiringSoon, daysLeft,
      live: { status: expiringSoon ? "expiring_soon" : "connected", detail: expiringSoon
        ? `Pinterest is connected${identifier ? ` as ${identifier}` : ""}, but its login expires in ${daysLeft} day${daysLeft === 1 ? "" : "s"}. Tap Reconnect soon.`
        : `Pinterest is connected${identifier ? ` as ${identifier}` : ""}${credentials.selectedBoardName ? ` (board: ${credentials.selectedBoardName})` : credentials.selectedBoardId ? " (board saved)" : " — pick a default board below"}.${credentials.refreshToken ? "" : " Reconnect to enable automatic refresh."}` },
    };
  } catch (error) {
    const failure = pinterestFailure(error, "Pinterest could not verify this login. Try again shortly.");
    return { ...savedBase, reasonCode: failure.reasonCode, fixUrl: failure.fixUrl || CONNECT_URL, live: { status: failure.reasonCode === "expired" ? "expired" : "configuration_required", detail: failure.detail } };
  }
}

module.exports = {
  CALLBACK_PATH, REQUIRED_SCOPES, BOARD_WRITE_SCOPE, PROFILE_SCOPE, APP_REVIEW_URL, CONNECT_URL, BOARD_WRITE_URL,
  STATE_TTL_SECONDS, REFRESH_EARLY_WINDOW_MS, ACCESS_TTL_SECONDS, REFRESH_TTL_SECONDS, TRIAL_MESSAGE,
  pinterestAppId, pinterestAppSecret, pinterestEnvironment, pinterestRedirectUri, pinterestAuthorizationUrl,
  pinterestScopes, pinterestState, pinterestRequestedScopes, normalizeScopes, missingPinterestScopes,
  trialWarning, pinterestProviderError, pinterestFailure, pinterestAccountPath, pinterestAccountIdentifier,
  storePinterestState, consumePinterestState, exchangePinterestCode,
  storePinterestCredentials, getPinterestCredentials, refreshPinterestCredentialsIfNeeded,
  resolvePinterestCredentials, deletePinterestCredentials, pinterestProfile,
  listPinterestBoards, selectPinterestBoard, createPinterestBoard, getPinterestConnectionStatus,
};

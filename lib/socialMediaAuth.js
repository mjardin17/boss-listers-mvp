// Social media authentication manager
// Handles OAuth flow and credential storage for all platforms
// See docs/OAUTH_SETUP.md for platform configuration guide

/** Platform replies that mean the saved authorization itself was refused. */
const CONSENT_FAILURE_PATTERN =
  /invalid_grant|unauthorized_client|consent_required|access_denied|revoked|expired token|invalid.*token|token.*invalid|access_token_invalid|authorization.*denied/i;

// Plain words for the owner. Google answers "invalid_grant" when it refuses a
// saved YouTube login, and by far the most common cause is the Google OAuth app
// still being in Testing mode, where Google expires refresh tokens after 7 days.
const YOUTUBE_TESTING_MODE_WARNING =
  "YouTube refused the saved login (invalid_grant). The Google app is probably still in Testing mode, where Google lets refresh tokens die after 7 days. Set the Google app to In production, then reconnect YouTube once.";

/**
 * Turn a platform's raw refusal into words the owner can act on. Every other
 * platform keeps its own short reason; YouTube's invalid_grant gets the
 * Testing-mode explanation instead of Google's error code.
 */
function plainRefreshFailureReason(platform, detail, fallback = "") {
  const text = `${detail || ""}`;
  if (String(platform || "").toLowerCase() === "youtube" && /invalid[_ ]grant|expired|revoked|invalid.*token/i.test(text))
    return YOUTUBE_TESTING_MODE_WARNING;
  return String(fallback || detail || "").slice(0, 180);
}

const OAUTH_CONFIGS = {
  instagram: {
    name: "Instagram",
    clientId: process.env.INSTAGRAM_CLIENT_ID,
    clientSecret: process.env.INSTAGRAM_CLIENT_SECRET,
    redirectUri: `${process.env.APP_URL}/api/oauth/instagram/callback`,
    authUrl: "https://api.instagram.com/oauth/authorize",
    // Instagram Business Login: the approval code is exchanged at api.instagram.com
    // (graph.instagram.com is for later long-lived token exchanges, not the code).
    tokenUrl: "https://api.instagram.com/oauth/access_token",
    scope: "instagram_business_basic,instagram_business_content_publish",
    apiBase: "https://graph.instagram.com/v18.0",
  },
  // TikTok Login Kit (web) + Content Posting API, v2. TikTok calls the app id a
  // "client key" and sends it as client_key, and wants scopes comma-separated.
  // Verified against developers.tiktok.com: /v2/auth/authorize/, /v2/oauth/token/.
  // The redirect URI must match one registered on the TikTok app exactly.
  tiktok: {
    name: "TikTok",
    clientId: process.env.TIKTOK_CLIENT_KEY || process.env.TIKTOK_CLIENT_ID,
    clientSecret: process.env.TIKTOK_CLIENT_SECRET,
    clientIdParam: "client_key",
    // TIKTOK_REDIRECT_URI lets the TikTok callback use the address registered
    // (and domain-verified) on the TikTok app when it differs from APP_URL.
    redirectUri: process.env.TIKTOK_REDIRECT_URI || `${process.env.APP_URL}/api/oauth/tiktok/callback`,
    authUrl: "https://www.tiktok.com/v2/auth/authorize/",
    tokenUrl: "https://open.tiktokapis.com/v2/oauth/token/",
    scope: process.env.TIKTOK_SCOPES || "user.info.basic,video.publish",
    apiBase: "https://open.tiktokapis.com/v2",
  },
  youtube: {
    name: "YouTube",
    clientId: process.env.YOUTUBE_CLIENT_ID,
    clientSecret: process.env.YOUTUBE_CLIENT_SECRET,
    redirectUri: `${process.env.APP_URL}/api/oauth/youtube/callback`,
    authUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: "https://oauth2.googleapis.com/token",
    scope: "https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube",
    // Google only returns a refresh token with offline access + a fresh consent screen.
    extraAuthParams: { access_type: "offline", prompt: "consent" },
    apiBase: "https://www.googleapis.com/youtube/v3",
  },
  facebook: {
    name: "Facebook",
    clientId: process.env.FACEBOOK_APP_ID,
    clientSecret: process.env.FACEBOOK_APP_SECRET,
    redirectUri: `${process.env.APP_URL}/api/oauth/facebook/callback`,
    authUrl: "https://www.facebook.com/v18.0/dialog/oauth",
    tokenUrl: "https://graph.facebook.com/v18.0/oauth/access_token",
    scope: "pages_manage_metadata,pages_read_engagement,pages_manage_posts",
    apiBase: "https://graph.facebook.com/v18.0",
  },
  twitter: {
    name: "Twitter/X",
    clientId: process.env.TWITTER_CLIENT_ID,
    clientSecret: process.env.TWITTER_CLIENT_SECRET,
    redirectUri: `${process.env.APP_URL}/api/oauth/twitter/callback`,
    authUrl: "https://twitter.com/i/oauth2/authorize",
    tokenUrl: "https://api.twitter.com/2/oauth2/token",
    scope: "tweet.write tweet.read users.read offline.access",
    pkce: true,
    basicAuth: true,
    apiBase: "https://api.twitter.com/2",
  },
  linkedin: {
    name: "LinkedIn",
    clientId: process.env.LINKEDIN_CLIENT_ID,
    clientSecret: process.env.LINKEDIN_CLIENT_SECRET,
    redirectUri: `${process.env.APP_URL}/api/oauth/linkedin/callback`,
    authUrl: "https://www.linkedin.com/oauth/v2/authorization",
    tokenUrl: "https://www.linkedin.com/oauth/v2/accessToken",
    // OpenID Connect gives the profile (r_liteprofile and /v2/me are retired).
    scope: "openid profile w_member_social",
    apiBase: "https://api.linkedin.com/v2",
  },
  snapchat: {
    name: "Snapchat",
    clientId: process.env.SNAPCHAT_CLIENT_ID,
    clientSecret: process.env.SNAPCHAT_CLIENT_SECRET,
    redirectUri: `${process.env.APP_URL}/api/oauth/snapchat/callback`,
    authUrl: "https://accounts.snapchat.com/accounts/oauth2/auth",
    tokenUrl: "https://accounts.snapchat.com/accounts/oauth2/token",
    scope: "snapchat-marketing-api",
    apiBase: "https://adsapi.snapchat.com/v1",
  },
  pinterest: {
    name: "Pinterest",
    clientId: process.env.PINTEREST_APP_ID || process.env.PINTEREST_CLIENT_ID,
    clientSecret: process.env.PINTEREST_APP_SECRET || process.env.PINTEREST_CLIENT_SECRET,
    redirectUri: `${process.env.APP_URL || ""}/api/channels/pinterest/callback`,
    authUrl: "https://www.pinterest.com/oauth/",
    tokenUrl: "https://api.pinterest.com/v5/oauth/token",
    scope: "boards:read,pins:read,pins:write",
    apiBase: "https://api.pinterest.com/v5",
  },
  // Threads API (Meta). Uses the Threads app id/secret from the Threads use case,
  // not the main Meta app id. Endpoints: threads.net/oauth/authorize, graph.threads.net.
  threads: {
    name: "Threads",
    clientId: process.env.THREADS_APP_ID,
    clientSecret: process.env.THREADS_APP_SECRET,
    redirectUri: `${process.env.APP_URL}/api/oauth/threads/callback`,
    authUrl: "https://threads.net/oauth/authorize",
    tokenUrl: "https://graph.threads.net/oauth/access_token",
    scope: "threads_basic,threads_content_publish",
    apiBase: "https://graph.threads.net/v1.0",
  },
};

/**
 * Get OAuth authorization URL for a platform
 */
function getAuthorizationUrl(platform, state) {
  const config = OAUTH_CONFIGS[platform];
  if (!config) throw new Error(`Unknown platform: ${platform}`);
  if (platform === "pinterest") {
    const pinterest = require("./pinterestTenant");
    return pinterest.pinterestAuthorizationUrl({ state, redirectUri: process.env.PINTEREST_REDIRECT_URI || config.redirectUri });
  }

  const params = new URLSearchParams({
    [config.clientIdParam || "client_id"]: config.clientId,
    redirect_uri: config.redirectUri,
    scope: config.scope,
    state,
    response_type: "code",
  });
  for (const [k, v] of Object.entries(config.extraAuthParams || {})) params.set(k, v);
  if (config.pkce) {
    params.set("code_challenge", pkceVerifier(state));
    params.set("code_challenge_method", "plain");
  }

  return `${config.authUrl}?${params.toString()}`;
}

/**
 * Exchange authorization code for access token
 */
/**
 * PKCE verifier derived from the (random, single-use, server-verified) state,
 * keyed with SECRET_KEY, so nothing extra has to be stored between the two legs.
 */
function pkceVerifier(state) {
  const crypto = require("crypto");
  return crypto
    .createHmac("sha256", process.env.SECRET_KEY || "pkce")
    .update(String(state))
    .digest("base64url");
}

async function getAccessToken(platform, code, state) {
  const config = OAUTH_CONFIGS[platform];
  if (!config) throw new Error(`Unknown platform: ${platform}`);
  if (platform === "pinterest") {
    const pinterest = require("./pinterestTenant");
    return pinterest.exchangePinterestCode(code, process.env.PINTEREST_REDIRECT_URI || config.redirectUri, pinterest.pinterestEnvironment(), { requestedScopes: pinterest.pinterestRequestedScopes(state) });
  }

  const headers = { "Content-Type": "application/x-www-form-urlencoded" };

  const body = new URLSearchParams({
    grant_type: "authorization_code",
    code,
    redirect_uri: config.redirectUri,
    [config.clientIdParam || "client_id"]: config.clientId,
    client_secret: config.clientSecret,
  });
  if (config.pkce) body.set("code_verifier", pkceVerifier(state));
  if (config.basicAuth) {
    headers.Authorization = `Basic ${Buffer.from(`${config.clientId}:${config.clientSecret}`).toString("base64")}`;
  }

  const response = await fetch(config.tokenUrl, {
    method: "POST",
    headers,
    body: body.toString(),
  });

  const data = await response.json().catch(() => ({}));
  // TikTok can answer HTTP 200 with { error, error_description } and no token.
  if (!response.ok || !data.access_token) {
    const reason =
      data.error_description ||
      (typeof data.error === "string" ? data.error : null) ||
      data.error_message ||
      data.error?.message ||
      JSON.stringify(data.error || data);
    throw new Error(`${platform} token exchange failed: ${reason}`);
  }

  if (platform === "threads") return threadsLongLived(config, data.access_token);
  return tokenResult(platform, data, null);
}

/**
 * Threads hands out a 1-hour key; swap it for a 60-day one. Threads has no
 * separate refresh token: the long-lived key itself is renewed, so it is also
 * stored as the refresh token for refreshAccessToken().
 */
async function threadsLongLived(config, shortToken) {
  const url = `https://graph.threads.net/access_token?${new URLSearchParams({
    grant_type: "th_exchange_token",
    client_secret: config.clientSecret,
    access_token: shortToken,
  })}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) {
    throw new Error(`threads long-lived exchange failed: ${data.error?.message || res.status}`);
  }
  return tokenResult("threads", { ...data, refresh_token: data.access_token }, null);
}

async function refreshThreadsToken(longToken) {
  const url = `https://graph.threads.net/refresh_access_token?${new URLSearchParams({
    grant_type: "th_refresh_token",
    access_token: longToken,
  })}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) return null;
  return tokenResult("threads", { ...data, refresh_token: data.access_token }, null);
}

/** Normalizes a token-endpoint answer. Scopes come back comma- or space-separated. */
function tokenResult(platform, data, previousRefreshToken, now = Date.now()) {
  const pinterest = platform === "pinterest" ? require("./pinterestTenant") : null;
  const expiresIn = Number(data.expires_in) > 0 ? Number(data.expires_in) : pinterest ? pinterest.ACCESS_TTL_SECONDS : null;
  const refreshToken = data.refresh_token || previousRefreshToken || null;
  const refreshExpiresIn = Number(data.refresh_token_expires_in) > 0 ? Number(data.refresh_token_expires_in) : pinterest && refreshToken ? pinterest.REFRESH_TTL_SECONDS : null;
  const scopes = typeof data.scope === "string" ? data.scope.split(/[\s,]+/).filter(Boolean) : [];
  return {
    platform,
    accessToken: data.access_token,
    refreshToken,
    expiresIn,
    expiresAt: expiresIn ? now + expiresIn * 1000 : null,
    scopes,
    ...(pinterest ? { refreshTokenExpiresAt: refreshExpiresIn ? now + refreshExpiresIn * 1000 : null } : {}),
    ...(data.open_id ? { openId: data.open_id } : {}),
  };
}

/**
 * Refresh access token if expired
 */
async function refreshAccessToken(platform, refreshToken, options = {}) {
  const out = await refreshAccessTokenDetailed(platform, refreshToken, options);
  return out.ok ? out.token : null;
}

/**
 * Same refresh, with the failure kept: kind is "consent" when the platform
 * refused the saved authorization (reconnect needed) and "transient" when it
 * looks retryable (network, 5xx, rate limit). Callers that only care whether
 * a token came back keep using refreshAccessToken().
 */
async function refreshAccessTokenDetailed(platform, refreshToken, options = {}) {
  const env = options.env || process.env;
  const fetchImpl = options.fetchImpl || fetch;
  const now = typeof options.now === "function" ? options.now() : (options.now ?? Date.now());
  const base = OAUTH_CONFIGS[platform];
  if (!base || !refreshToken)
    return { ok: false, kind: "consent", reason: `no saved refresh token for ${platform}` };
  const envPairs = {
    instagram: ["INSTAGRAM_CLIENT_ID", "INSTAGRAM_CLIENT_SECRET"],
    tiktok: ["TIKTOK_CLIENT_KEY", "TIKTOK_CLIENT_SECRET"],
    youtube: ["YOUTUBE_CLIENT_ID", "YOUTUBE_CLIENT_SECRET"],
    facebook: ["FACEBOOK_APP_ID", "FACEBOOK_APP_SECRET"],
    twitter: ["TWITTER_CLIENT_ID", "TWITTER_CLIENT_SECRET"],
    linkedin: ["LINKEDIN_CLIENT_ID", "LINKEDIN_CLIENT_SECRET"],
    pinterest: ["PINTEREST_CLIENT_ID", "PINTEREST_CLIENT_SECRET"],
    threads: ["THREADS_APP_ID", "THREADS_APP_SECRET"],
  };
  const [idKey, secretKey] = envPairs[platform] || [];
  const config = {
    ...base,
    clientId: (
      platform === "tiktok" ? env.TIKTOK_CLIENT_KEY || env.TIKTOK_CLIENT_ID
      : platform === "pinterest" ? env.PINTEREST_APP_ID || env.PINTEREST_CLIENT_ID
      : platform === "facebook" ? env.FACEBOOK_APP_ID || env.FB_APP_ID
      : env[idKey]
    ) || base.clientId,
    clientSecret: (
      platform === "pinterest" ? env.PINTEREST_APP_SECRET || env.PINTEREST_CLIENT_SECRET
      : platform === "facebook" ? env.FACEBOOK_APP_SECRET || env.FB_APP_SECRET
      : env[secretKey]
    ) || base.clientSecret,
  };
  try {
    if (platform === "threads") {
      const url = `https://graph.threads.net/refresh_access_token?${new URLSearchParams({ grant_type: "th_refresh_token", access_token: refreshToken })}`;
      const response = await fetchImpl(url, { signal: AbortSignal.timeout(10_000) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.access_token) return { ok: false, kind: response.status === 401 || response.status === 400 ? "consent" : "transient", reason: `Threads refresh HTTP ${response.status}` };
      return { ok: true, token: tokenResult(platform, { ...data, refresh_token: data.refresh_token || data.access_token }, refreshToken, now) };
    }
    if (platform === "instagram") {
      const url = `https://graph.instagram.com/refresh_access_token?${new URLSearchParams({ grant_type: "ig_refresh_token", access_token: refreshToken })}`;
      const response = await fetchImpl(url, { signal: AbortSignal.timeout(10_000) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.access_token) return { ok: false, kind: response.status === 401 || response.status === 400 ? "consent" : "transient", reason: `Instagram refresh HTTP ${response.status}` };
      return { ok: true, token: tokenResult(platform, { ...data, refresh_token: data.refresh_token || data.access_token }, refreshToken, now) };
    }
    // The standalone refresher uses the same Standard default as tenant OAuth.
    const endpoint = platform === "pinterest"
      ? require("./pinterestTenant").pinterestEnvironment(env.PINTEREST_API_ENV).tokenUrl
      : config.tokenUrl;
    const headers = { "Content-Type": "application/x-www-form-urlencoded" };
    if (config.basicAuth) headers.Authorization = `Basic ${Buffer.from(`${config.clientId}:${config.clientSecret}`).toString("base64")}`;
    if (platform === "pinterest") headers.Authorization = `Basic ${Buffer.from(`${config.clientId}:${config.clientSecret}`).toString("base64")}`;
    const body = new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshToken });
    if (platform === "pinterest") body.set("continuous_refresh", "true");
    if (!config.basicAuth && platform !== "pinterest") {
      body.set(config.clientIdParam || "client_id", config.clientId || "");
      body.set("client_secret", config.clientSecret || "");
    }
    const response = await fetchImpl(endpoint, { method: "POST", headers, body: body.toString(), signal: AbortSignal.timeout(10_000) });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.access_token) {
      if (platform === "pinterest") {
        const pinterest = require("./pinterestTenant");
        const failure = pinterest.pinterestProviderError(response.status, data, "Pinterest could not refresh this login. Try again shortly.");
        return { ok: false, kind: ["trial", "app_access", "expired", "missing_permission"].includes(failure.reasonCode) ? "consent" : "transient", reason: failure.message, reasonCode: failure.reasonCode, ...(failure.fixUrl ? { fixUrl: failure.fixUrl } : {}) };
      }
      const reason = String(data?.error_description || data?.error?.message || data?.error || `HTTP ${response.status}`).slice(0, 180);
      const text = `${data?.error || ""} ${reason}`;
      const kind = /5\d\d|429|rate/i.test(String(response.status)) ? "transient" : CONSENT_FAILURE_PATTERN.test(text) || response.status === 400 || response.status === 401 ? "consent" : "transient";
      return { ok: false, kind, reason: plainRefreshFailureReason(platform, text || reason, reason) };
    }
    return { ok: true, token: tokenResult(platform, data, refreshToken, now) };
  } catch (error) {
    if (platform === "pinterest") {
      const failure = require("./pinterestTenant").pinterestFailure(error, "Pinterest could not refresh this login. Try again shortly.");
      return { ok: false, kind: ["trial", "app_access", "expired", "missing_permission"].includes(failure.reasonCode) ? "consent" : "transient", reason: failure.detail, reasonCode: failure.reasonCode, ...(failure.fixUrl ? { fixUrl: failure.fixUrl } : {}) };
    }
    return { ok: false, kind: "transient", reason: String(error?.message || error).slice(0, 180) };
  }
}

/**
 * Platform-specific profile fetching. Single source of truth — used both
 * by pages/api/oauth/[platform]/callback.js (right after connecting, for
 * a display name) and by the live-check path in pages/api/social/status.js
 * (?live=true — proves a STORED token still actually works, not just that
 * a row exists). Each returns { identifier, data }.
 */
const PROFILE_FETCHERS = {
  instagram: async (accessToken) => {
    const res = await fetch("https://graph.instagram.com/me?fields=username,id", {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`Instagram profile fetch failed: ${res.status}`);
    const data = await res.json();
    return { identifier: data.username, data: { instagramId: data.id, username: data.username } };
  },
  tiktok: async (accessToken) => {
    const res = await fetch(
      "https://open.tiktokapis.com/v2/user/info/?fields=open_id,union_id,avatar_url,display_name",
      {
        headers: { Authorization: `Bearer ${accessToken}` },
        signal: AbortSignal.timeout(10_000),
      },
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok || (data.error && data.error.code && data.error.code !== "ok")) {
      throw new Error(`TikTok profile fetch failed: ${(data.error && data.error.message) || res.status}`);
    }
    const user = (data.data && data.data.user) || {};
    return {
      identifier: user.display_name || user.open_id || null,
      data: {
        tiktokOpenId: user.open_id || null,
        displayName: user.display_name || null,
        avatarUrl: user.avatar_url || null,
      },
    };
  },
  youtube: async (accessToken) => {
    const res = await fetch("https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true", {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`YouTube profile fetch failed: ${res.status}`);
    const data = await res.json();
    const channel = data.items?.[0];
    return {
      identifier: channel?.snippet?.title,
      data: { channelId: channel?.id, channelTitle: channel?.snippet?.title },
    };
  },
  facebook: async (accessToken) => {
    const res = await fetch("https://graph.facebook.com/me?fields=id,name", {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`Facebook profile fetch failed: ${res.status}`);
    const data = await res.json();
    return { identifier: data.name, data: { facebookId: data.id, name: data.name } };
  },
  twitter: async (accessToken) => {
    const res = await fetch("https://api.twitter.com/2/users/me", {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`Twitter profile fetch failed: ${res.status}`);
    const data = await res.json();
    return {
      identifier: data.data?.username,
      data: { twitterId: data.data?.id, username: data.data?.username },
    };
  },
  linkedin: async (accessToken) => {
    const res = await fetch("https://api.linkedin.com/v2/userinfo", {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`LinkedIn profile fetch failed: ${res.status}`);
    const data = await res.json();
    // sub is the member id used in posts as urn:li:person:<sub>
    return { identifier: data.name || data.sub, data: { linkedinId: data.sub, name: data.name } };
  },
  snapchat: async (accessToken) => {
    const res = await fetch("https://adsapi.snapchat.com/v1/me", {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`Snapchat profile fetch failed: ${res.status}`);
    const data = await res.json();
    return { identifier: data.id, data: { snapchatId: data.id } };
  },
  pinterest: async (accessToken, fetchImpl = fetch) => {
    const pinterest = require("./pinterestTenant");
    const profile = await pinterest.pinterestProfile(accessToken, pinterest.pinterestEnvironment(), { fetchImpl });
    return { identifier: profile.username, data: { pinterestId: profile.id || profile.username, username: profile.username } };
  },
  threads: async (accessToken) => {
    const res = await fetch("https://graph.threads.net/v1.0/me?fields=id,username", {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`Threads profile fetch failed: ${res.status}`);
    const data = await res.json();
    return { identifier: data.username, data: { threadsId: data.id, username: data.username } };
  },
};

module.exports = {
  OAUTH_CONFIGS,
  CONSENT_FAILURE_PATTERN,
  YOUTUBE_TESTING_MODE_WARNING,
  plainRefreshFailureReason,
  getAuthorizationUrl,
  getAccessToken,
  refreshAccessToken,
  refreshAccessTokenDetailed,
  tokenResult,
  PROFILE_FETCHERS,
};

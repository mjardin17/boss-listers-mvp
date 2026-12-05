// Social media authentication manager
// Handles OAuth flow and credential storage for all platforms
// See docs/OAUTH_SETUP.md for platform configuration guide

const crypto = require("crypto");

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
    redirectUri: `${process.env.APP_URL}/api/oauth/tiktok/callback`,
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
    // Upload plus read-only channel identity. The full `youtube` scope is broader than posting needs.
    scope: "https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly",
    extraAuthParams: { access_type: "offline", prompt: "consent", include_granted_scopes: "true" },
    envKeys: ["YOUTUBE_CLIENT_ID", "YOUTUBE_CLIENT_SECRET"],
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
    name: "X",
    clientId: process.env.TWITTER_CLIENT_ID,
    clientSecret: process.env.TWITTER_CLIENT_SECRET,
    redirectUri: `${process.env.APP_URL}/api/oauth/twitter/callback`,
    authUrl: "https://x.com/i/oauth2/authorize",
    tokenUrl: "https://api.x.com/2/oauth2/token",
    // media.write is required for the v2 media upload. offline.access returns a refresh token.
    scope: "tweet.read tweet.write users.read media.write offline.access",
    pkce: true,
    tokenAuth: "basic",
    envKeys: ["TWITTER_CLIENT_ID", "TWITTER_CLIENT_SECRET"],
    apiBase: "https://api.x.com/2",
  },
  linkedin: {
    name: "LinkedIn",
    clientId: process.env.LINKEDIN_CLIENT_ID,
    clientSecret: process.env.LINKEDIN_CLIENT_SECRET,
    redirectUri: `${process.env.APP_URL}/api/oauth/linkedin/callback`,
    authUrl: "https://www.linkedin.com/oauth/v2/authorization",
    tokenUrl: "https://www.linkedin.com/oauth/v2/accessToken",
    // openid + profile replace the retired r_liteprofile /v2/me call. w_member_social posts as the member.
    scope: "openid profile w_member_social",
    envKeys: ["LINKEDIN_CLIENT_ID", "LINKEDIN_CLIENT_SECRET"],
    apiBase: "https://api.linkedin.com/v2",
  },
  snapchat: {
    name: "Snapchat",
    clientId: process.env.SNAPCHAT_CLIENT_ID,
    clientSecret: process.env.SNAPCHAT_CLIENT_SECRET,
    redirectUri: `${process.env.APP_URL}/api/oauth/snapchat/callback`,
    authUrl: "https://accounts.snapchat.com/accounts/oauth2/auth",
    tokenUrl: "https://accounts.snapchat.com/accounts/oauth2/token",
    // Login is Snap's business OAuth. Organic Spotlight posting is a separate, partner-only Public Profile API.
    scope: "snapchat-marketing-api",
    envKeys: ["SNAPCHAT_CLIENT_ID", "SNAPCHAT_CLIENT_SECRET"],
    apiBase: "https://adsapi.snapchat.com/v1",
  },
  pinterest: {
    name: "Pinterest",
    clientId: process.env.PINTEREST_CLIENT_ID,
    clientSecret: process.env.PINTEREST_CLIENT_SECRET,
    redirectUri: `${process.env.APP_URL}/api/oauth/pinterest/callback`,
    authUrl: "https://www.pinterest.com/oauth/",
    tokenUrl: "https://api.pinterest.com/v5/oauth/token",
    scope: "boards:read,pins:read,pins:write,user_accounts:read",
    tokenAuth: "basic",
    envKeys: ["PINTEREST_CLIENT_ID", "PINTEREST_CLIENT_SECRET"],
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
    envKeys: ["THREADS_APP_ID", "THREADS_APP_SECRET"],
    apiBase: "https://graph.threads.net/v1.0",
  },
};

/** PKCE verifier derived from the stored OAuth state. It is not put in the browser URL. */
function pkceVerifier(state) {
  const secret = process.env.SECRET_KEY;
  if (!secret) throw new Error("SECRET_KEY is not set, so X cannot be connected");
  return crypto.createHmac("sha256", secret).update(`pkce:${state}`).digest("base64url");
}

function pkceChallenge(verifier) {
  return crypto.createHash("sha256").update(verifier).digest("base64url");
}

/**
 * Get OAuth authorization URL for a platform
 */
function getAuthorizationUrl(platform, state) {
  const config = OAUTH_CONFIGS[platform];
  if (!config) throw new Error(`Unknown platform: ${platform}`);

  const params = new URLSearchParams({
    [config.clientIdParam || "client_id"]: config.clientId,
    redirect_uri: config.redirectUri,
    scope: config.scope,
    state,
    response_type: "code",
  });
  if (config.extraAuthParams) {
    for (const [key, value] of Object.entries(config.extraAuthParams)) params.set(key, value);
  }
  if (config.pkce) {
    params.set("code_challenge", pkceChallenge(pkceVerifier(state)));
    params.set("code_challenge_method", "S256");
  }

  return `${config.authUrl}?${params.toString()}`;
}

function tokenRequest(config, fields) {
  const headers = { "Content-Type": "application/x-www-form-urlencoded" };
  const body = new URLSearchParams(fields);
  if (config.tokenAuth === "basic") {
    headers.Authorization = `Basic ${Buffer.from(`${config.clientId}:${config.clientSecret}`).toString("base64")}`;
  } else {
    body.set(config.clientIdParam || "client_id", config.clientId);
    body.set("client_secret", config.clientSecret);
  }
  return { headers, body };
}

/**
 * Exchange authorization code for access token
 */
async function preferThreadsLongLived(config, data) {
  const url = new URL("https://graph.threads.net/access_token");
  url.searchParams.set("grant_type", "th_exchange_token");
  url.searchParams.set("client_secret", config.clientSecret);
  url.searchParams.set("access_token", data.access_token);
  try {
    const response = await fetch(url, { method: "GET" });
    const longLived = await response.json().catch(() => ({}));
    if (response.ok && longLived.access_token) {
      return { ...data, access_token: longLived.access_token, expires_in: longLived.expires_in, refresh_token: longLived.access_token };
    }
  } catch { /* keep the one-hour token */ }
  return { ...data, refresh_token: data.refresh_token || data.access_token };
}

async function getAccessToken(platform, code, extras = {}) {
  const config = OAUTH_CONFIGS[platform];
  if (!config) throw new Error(`Unknown platform: ${platform}`);

  const fields = {
    grant_type: "authorization_code",
    code,
    redirect_uri: config.redirectUri,
  };
  if (config.pkce) {
    if (!extras.state) throw new Error("X connect is missing its login state");
    fields.client_id = config.clientId;
    fields.code_verifier = pkceVerifier(extras.state);
  }
  const { headers, body } = tokenRequest(config, fields);

  const response = await fetch(config.tokenUrl, {
    method: "POST",
    headers,
    body: body.toString(),
  });

  let data = await response.json().catch(() => ({}));
  // TikTok can answer HTTP 200 with { error, error_description } and no token.
  if (!response.ok || !data.access_token) {
    const reason = data.error_description
      || (typeof data.error === "string" ? data.error : null)
      || data.error_message || data.error?.message || JSON.stringify(data.error || data);
    throw new Error(`${platform} token exchange failed: ${reason}`);
  }

  if (platform === "threads") data = await preferThreadsLongLived(config, data);
  const result = tokenResult(platform, data, null);
  if (platform === "threads" && !result.refreshToken) result.refreshToken = result.accessToken;
  return result;
}

/** Normalizes a token-endpoint answer. Scopes come back comma- or space-separated. */
function tokenResult(platform, data, previousRefreshToken) {
  const expiresIn = Number(data.expires_in) || null;
  const scopes = typeof data.scope === "string" ? data.scope.split(/[\s,]+/).filter(Boolean) : [];
  return {
    platform,
    accessToken: data.access_token,
    refreshToken: data.refresh_token || previousRefreshToken || null,
    expiresIn,
    expiresAt: expiresIn ? Date.now() + expiresIn * 1000 : null,
    scopes,
    ...(data.open_id ? { openId: data.open_id } : {}),
  };
}

/**
 * Refresh access token if expired
 */
async function refreshAccessToken(platform, refreshToken) {
  const config = OAUTH_CONFIGS[platform];
  if (!config || !refreshToken) return null;

  try {
    if (platform === "threads") {
      const url = new URL("https://graph.threads.net/refresh_access_token");
      url.searchParams.set("grant_type", "th_refresh_token");
      url.searchParams.set("access_token", refreshToken);
      const response = await fetch(url, { method: "GET" });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.access_token) return null;
      const result = tokenResult(platform, data, data.access_token);
      result.refreshToken = result.accessToken;
      return result;
    }

    const fields = { grant_type: "refresh_token", refresh_token: refreshToken };
    if (config.pkce) fields.client_id = config.clientId;
    const { headers, body } = tokenRequest(config, fields);
    const response = await fetch(config.tokenUrl, { method: "POST", headers, body: body.toString() });

    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.access_token) return null;

    return tokenResult(platform, data, refreshToken);
  } catch {
    return null;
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
    const res = await fetch('https://graph.instagram.com/me?fields=username,id', {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`Instagram profile fetch failed: ${res.status}`);
    const data = await res.json();
    return { identifier: data.username, data: { instagramId: data.id, username: data.username } };
  },
  tiktok: async (accessToken) => {
    const res = await fetch('https://open.tiktokapis.com/v2/user/info/?fields=open_id,union_id,avatar_url,display_name', {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(10_000),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || (data.error && data.error.code && data.error.code !== 'ok')) {
      throw new Error(`TikTok profile fetch failed: ${(data.error && data.error.message) || res.status}`);
    }
    const user = (data.data && data.data.user) || {};
    return {
      identifier: user.display_name || user.open_id || null,
      data: { tiktokOpenId: user.open_id || null, displayName: user.display_name || null, avatarUrl: user.avatar_url || null },
    };
  },
  youtube: async (accessToken) => {
    const res = await fetch('https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true', {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`YouTube profile fetch failed: ${res.status}`);
    const data = await res.json();
    const channel = data.items?.[0];
    return { identifier: channel?.snippet?.title, data: { channelId: channel?.id, channelTitle: channel?.snippet?.title } };
  },
  facebook: async (accessToken) => {
    const res = await fetch('https://graph.facebook.com/me?fields=id,name', {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`Facebook profile fetch failed: ${res.status}`);
    const data = await res.json();
    return { identifier: data.name, data: { facebookId: data.id, name: data.name } };
  },
  twitter: async (accessToken) => {
    const res = await fetch('https://api.x.com/2/users/me', {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`X profile fetch failed: ${res.status}`);
    const data = await res.json();
    return { identifier: data.data?.username, data: { twitterId: data.data?.id, username: data.data?.username } };
  },
  linkedin: async (accessToken) => {
    const res = await fetch('https://api.linkedin.com/v2/userinfo', {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`LinkedIn profile fetch failed: ${res.status}`);
    const data = await res.json();
    const id = data.sub;
    return { identifier: data.name || id, data: { linkedinId: id, linkedinUrn: id ? `urn:li:person:${id}` : null } };
  },
  snapchat: async (accessToken) => {
    const res = await fetch('https://adsapi.snapchat.com/v1/me', {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`Snapchat profile fetch failed: ${res.status}`);
    const data = await res.json();
    const me = data.me || data;
    return { identifier: me.display_name || me.email || me.id, data: { snapchatId: me.id || null } };
  },
  pinterest: async (accessToken) => {
    const res = await fetch('https://api.pinterest.com/v5/user_account', {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`Pinterest profile fetch failed: ${res.status}`);
    const data = await res.json();
    return { identifier: data.username, data: { pinterestId: data.id || data.username, username: data.username } };
  },
  threads: async (accessToken) => {
    const res = await fetch('https://graph.threads.net/v1.0/me?fields=id,username', {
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
  getAuthorizationUrl,
  getAccessToken,
  pkceVerifier,
  refreshAccessToken,
  tokenResult,
  PROFILE_FETCHERS,
};

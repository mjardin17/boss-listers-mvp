// Social media authentication manager
// Handles OAuth flow and credential storage for all platforms
// See docs/OAUTH_SETUP.md for platform configuration guide

const OAUTH_CONFIGS = {
  instagram: {
    name: "Instagram",
    clientId: process.env.INSTAGRAM_CLIENT_ID,
    clientSecret: process.env.INSTAGRAM_CLIENT_SECRET,
    redirectUri: `${process.env.APP_URL}/api/oauth/instagram/callback`,
    authUrl: "https://api.instagram.com/oauth/authorize",
    tokenUrl: "https://graph.instagram.com/v18.0/oauth/access_token",
    scope: "instagram_business_basic,instagram_business_content_publish",
    apiBase: "https://graph.instagram.com/v18.0",
  },
  tiktok: {
    name: "TikTok",
    clientId: process.env.TIKTOK_CLIENT_ID,
    clientSecret: process.env.TIKTOK_CLIENT_SECRET,
    redirectUri: `${process.env.APP_URL}/api/oauth/tiktok/callback`,
    authUrl: "https://www.tiktok.com/v2/auth/authorize/",
    tokenUrl: "https://open.tiktokapis.com/v2/oauth/token/",
    scope: "user.info.basic,video.publish",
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
    scope: "tweet.write tweet.read offline.access",
    apiBase: "https://api.twitter.com/2",
  },
  linkedin: {
    name: "LinkedIn",
    clientId: process.env.LINKEDIN_CLIENT_ID,
    clientSecret: process.env.LINKEDIN_CLIENT_SECRET,
    redirectUri: `${process.env.APP_URL}/api/oauth/linkedin/callback`,
    authUrl: "https://www.linkedin.com/oauth/v2/authorization",
    tokenUrl: "https://www.linkedin.com/oauth/v2/accessToken",
    scope: "w_member_social",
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
    clientId: process.env.PINTEREST_APP_ID,
    clientSecret: process.env.PINTEREST_APP_SECRET,
    redirectUri: `${process.env.APP_URL}/api/channels/pinterest/callback`,
    authUrl: "https://www.pinterest.com/oauth/",
    tokenUrl: (process.env.PINTEREST_API_ENV || "trial").toLowerCase() === "trial" ? "https://api-sandbox.pinterest.com/v5/oauth/token" : "https://api.pinterest.com/v5/oauth/token",
    scope: "boards:read,boards:write,pins:read,pins:write,user_accounts:read",
    apiBase: (process.env.PINTEREST_API_ENV || "trial").toLowerCase() === "trial" ? "https://api-sandbox.pinterest.com/v5" : "https://api.pinterest.com/v5",
  },
  threads: {
    name: "Threads",
    clientId: process.env.THREADS_APP_ID || process.env.INSTAGRAM_CLIENT_ID,
    clientSecret: process.env.THREADS_APP_SECRET || process.env.INSTAGRAM_CLIENT_SECRET,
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

  const params = new URLSearchParams({
    ...(platform.toLowerCase() === "tiktok" ? { client_key: config.clientId } : { client_id: config.clientId }),
    redirect_uri: config.redirectUri,
    scope: config.scope,
    state,
    response_type: "code",
    ...(platform.toLowerCase() === "youtube" ? { access_type: "offline", prompt: "consent" } : {}),
  });

  return `${config.authUrl}?${params.toString()}`;
}

/**
 * Exchange authorization code for access token
 */
async function getAccessToken(platform, code) {
  const config = OAUTH_CONFIGS[platform];
  if (!config) throw new Error(`Unknown platform: ${platform}`);

  const isPinterest = platform.toLowerCase() === "pinterest";
  const isTikTok = platform.toLowerCase() === "tiktok";
  const headers = { "Content-Type": "application/x-www-form-urlencoded" };
  if (isPinterest) headers.Authorization = `Basic ${Buffer.from(`${config.clientId}:${config.clientSecret}`).toString("base64")}`;

  const body = new URLSearchParams({
    grant_type: "authorization_code",
    code,
    redirect_uri: config.redirectUri,
    ...(isPinterest ? { continuous_refresh: "true" } : isTikTok ? { client_key: config.clientId, client_secret: config.clientSecret } : { client_id: config.clientId, client_secret: config.clientSecret }),
  });

  const response = await fetch(config.tokenUrl, {
    method: "POST",
    headers,
    body: body.toString(),
  });

  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Token exchange failed");

  return {
    platform,
    accessToken: data.access_token,
    refreshToken: data.refresh_token || null,
    expiresIn: data.expires_in,
    expiresAt: Date.now() + (data.expires_in * 1000),
  };
}

/**
 * Refresh access token if expired
 */
async function refreshAccessToken(platform, refreshToken, { fetchImpl = fetch, env = process.env, now = Date.now() } = {}) {
  const id = String(platform || "").toLowerCase();
  const config = OAUTH_CONFIGS[id];
  if (!config || !refreshToken) return null;
  const platformEnv = id === "twitter" ? "TWITTER" : id.toUpperCase();
  const clientId = id === "pinterest" ? env.PINTEREST_APP_ID : id === "threads" ? (env.THREADS_APP_ID || env.INSTAGRAM_CLIENT_ID) : id === "facebook" ? (env.FB_APP_ID || env.FACEBOOK_APP_ID) : (env[`${platformEnv}_CLIENT_ID`] || config.clientId);
  const clientSecret = id === "pinterest" ? env.PINTEREST_APP_SECRET : id === "threads" ? (env.THREADS_APP_SECRET || env.INSTAGRAM_CLIENT_SECRET) : id === "facebook" ? (env.FB_APP_SECRET || env.FACEBOOK_APP_SECRET) : (env[`${platformEnv}_CLIENT_SECRET`] || config.clientSecret);
  if (id !== "instagram" && id !== "facebook" && (!clientId || !clientSecret)) return null;

  try {
    let url = config.tokenUrl;
    let method = "POST";
    const headers = { "Content-Type": "application/x-www-form-urlencoded" };
    const body = new URLSearchParams();
    if (id === "instagram" || id === "threads") {
      url = id === "instagram"
        ? "https://graph.instagram.com/refresh_access_token"
        : "https://graph.threads.net/refresh_access_token";
      method = "GET";
      const params = new URLSearchParams({ grant_type: id === "instagram" ? "ig_refresh_token" : "th_refresh_token", access_token: refreshToken });
      url = `${url}?${params}`;
    } else if (id === "facebook") {
      // Facebook long-lived tokens are exchanged rather than refreshed with a refresh_token grant.
      url = "https://graph.facebook.com/v18.0/oauth/access_token";
      body.set("grant_type", "fb_exchange_token");
      body.set("client_id", clientId);
      body.set("client_secret", clientSecret);
      body.set("fb_exchange_token", refreshToken);
    } else {
      body.set("grant_type", "refresh_token");
      body.set("refresh_token", refreshToken);
      if (id === "pinterest") {
        headers.Authorization = `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`;
        body.set("continuous_refresh", "true");
      } else if (id === "twitter") {
        headers.Authorization = `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`;
      } else if (id === "tiktok") {
        body.set("client_key", clientId);
        body.set("client_secret", clientSecret);
      } else {
        body.set("client_id", clientId);
        body.set("client_secret", clientSecret);
      }
    }
    const response = await fetchImpl(url, { method, headers, ...(method === "POST" ? { body: body.toString() } : {}), signal: AbortSignal.timeout(15_000) });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.access_token) return null;
    return {
      platform: id,
      accessToken: data.access_token,
      // TikTok and X rotate refresh tokens. Persist a returned replacement immediately.
      refreshToken: data.refresh_token || refreshToken,
      expiresIn: Number(data.expires_in || 0) || null,
      expiresAt: Number(data.expires_in) > 0 ? now() + Number(data.expires_in) * 1000 : null,
      scopes: data.scope ? String(data.scope).split(/[ ,]+/).filter(Boolean) : undefined,
    };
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
    const res = await fetch('https://open.tiktokapis.com/v2/user/info/?fields=open_id,username', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({}),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`TikTok profile fetch failed: ${res.status}`);
    const data = await res.json();
    return { identifier: data.data?.user?.username || data.data?.user?.open_id, data: { tiktokId: data.data?.user?.open_id } };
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
    const res = await fetch('https://api.twitter.com/2/users/me', {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`Twitter profile fetch failed: ${res.status}`);
    const data = await res.json();
    return { identifier: data.data?.username, data: { twitterId: data.data?.id, username: data.data?.username } };
  },
  linkedin: async (accessToken) => {
    const res = await fetch('https://api.linkedin.com/v2/me', {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`LinkedIn profile fetch failed: ${res.status}`);
    const data = await res.json();
    return { identifier: data.id, data: { linkedinId: data.id } };
  },
  snapchat: async (accessToken) => {
    const res = await fetch('https://adsapi.snapchat.com/v1/me', {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`Snapchat profile fetch failed: ${res.status}`);
    const data = await res.json();
    return { identifier: data.id, data: { snapchatId: data.id } };
  },
  pinterest: async (accessToken) => {
    const sandbox = (process.env.PINTEREST_API_ENV || "trial").toLowerCase() === "trial";
    const apiBase = sandbox ? "https://api-sandbox.pinterest.com/v5" : "https://api.pinterest.com/v5";
    const res = await fetch(`${apiBase}/user_account`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`Pinterest profile fetch failed: ${res.status}`);
    const data = await res.json();
    return { identifier: data.username, data: { pinterestId: data.id || data.username, username: data.username } };
  },
  threads: async (accessToken) => {
    const res = await fetch("https://graph.threads.net/v1.0/me?fields=id,username", {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`Threads profile fetch failed: ${res.status}`);
    const data = await res.json();
    return { identifier: data.username || data.id, data: { threadsId: data.id, username: data.username } };
  },
};

module.exports = {
  OAUTH_CONFIGS,
  getAuthorizationUrl,
  getAccessToken,
  refreshAccessToken,
  PROFILE_FETCHERS,
};

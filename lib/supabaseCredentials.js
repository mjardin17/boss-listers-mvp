// lib/supabaseCredentials.js
// Supabase-backed credential storage with encryption

const tokenManager = require('./tokenManager');

/**
 * Store social media credentials for a user after OAuth callback.
 *
 * `channelId` (YouTube only) stores one row per channel so several channels
 * (Cards, Diecast, ...) can coexist, each with its own refresh token plus
 * public channel metadata (title, thumbnail, subscriber count).
 */
async function storeSocialMediaCredentials(env, userId, platform, oauthData, { channelId, channelTitle, channelThumbnailUrl, channelSubscriberCount } = {}) {
  if (!userId) {
    throw new Error('User ID is required');
  }

  if (!platform) {
    throw new Error('Platform is required');
  }

  if (!oauthData || !oauthData.accessToken) {
    throw new Error('Access token is required');
  }

  const credentialData = {
    accessToken: oauthData.accessToken,
    refreshToken: oauthData.refreshToken || null,
    expiresAt: oauthData.expiresAt || null,
    expiresIn: oauthData.expiresIn || null,
    scopes: oauthData.scopes || [],
    accountIdentifier: oauthData.accountIdentifier || null,
    additionalData: oauthData.additionalData || {},
  };

  return tokenManager.storeCredentials(env, userId, platform, credentialData, {
    channelId,
    channelTitle,
    channelThumbnailUrl,
    channelSubscriberCount,
  });
}

/**
 * Retrieve and decrypt credentials for a platform.
 *
 * When `channelId` is given (YouTube), returns that channel's row only.
 * Without it, returns the first row for the platform (legacy behavior).
 */
async function getSocialMediaCredentials(env, userId, platform, { channelId } = {}) {
  if (!userId) {
    throw new Error('User ID is required');
  }

  if (!platform) {
    throw new Error('Platform is required');
  }

  return tokenManager.getCredentials(env, userId, platform, { channelId });
}

/**
 * List every credential row for a platform (safe metadata only, never the
 * decrypted tokens). YouTube: all of one user's channels.
 */
async function listSocialMediaCredentials(env, userId, platform) {
  if (!userId) {
    throw new Error('User ID is required');
  }

  if (!platform) {
    throw new Error('Platform is required');
  }

  return tokenManager.listCredentials(env, userId, platform);
}

/**
 * List one user's connected YouTube channels (safe metadata only).
 */
async function listYouTubeChannels(env, userId) {
  if (!userId) {
    throw new Error('User ID is required');
  }

  return tokenManager.listCredentials(env, userId, 'youtube');
}

/**
 * Delete credentials for a platform, optionally one channel.
 */
async function deleteSocialMediaCredentials(env, userId, platform, { channelId } = {}) {
  if (!userId || !platform) {
    throw new Error('User ID and platform are required');
  }

  return tokenManager.deleteCredentials(env, userId, platform, { channelId });
}

/**
 * Refresh credentials if expired
 * Returns updated credentials or null if refresh not supported
 */
async function writeTokenRefreshLog(env, row) {
  const { rest } = require('./supabaseRest');
  return rest(env, 'POST', '/token_refresh_log', {
    user_id: row.userId, platform: String(row.platform || '').toLowerCase(), outcome: row.outcome,
    reason_code: row.reasonCode || null, refresh_token_rotated: Boolean(row.refreshTokenRotated),
    checked_at: new Date(row.checkedAt || Date.now()).toISOString(),
  });
}

async function refreshCredentialsIfNeeded(env, userId, platform, options = {}) {
  const bufferMs = options.refreshWindowMs ?? options.bufferMs ?? 5 * 60 * 1000;
  const now = typeof options.now === 'function' ? options.now() : (options.now ?? Date.now());
  const log = options.log || ((logEnv, row) => writeTokenRefreshLog(logEnv, row));
  const credentials = await getSocialMediaCredentials(env, userId, platform);
  const record = async (outcome, reasonCode, refreshTokenRotated = false) => {
    try { await log(env, { userId, platform, outcome, reasonCode, refreshTokenRotated, checkedAt: now }); } catch { /* best effort */ }
  };
  if (!credentials) { await record('needs_reconnect', 'credential_missing'); return null; }
  const expiresAt = Number(credentials.expiresAt || 0);
  if (!expiresAt || expiresAt > now + bufferMs) { await record('not_due', null); return credentials; }
  if (!credentials.refreshToken) { await record('needs_reconnect', 'refresh_token_missing'); return credentials; }
  const auth = require('./socialMediaAuth');
  const result = await auth.refreshAccessTokenDetailed(platform, credentials.refreshToken, options);
  if (!result?.ok || !result.token) {
    await record(result?.kind === 'consent' ? 'needs_reconnect' : 'failed', result?.kind === 'consent' ? 'provider_refused' : 'provider_unavailable');
    return credentials;
  }
  const fresh = result.token;
  const merged = { ...fresh, refreshToken: fresh.refreshToken || credentials.refreshToken || null,
    scopes: fresh.scopes?.length ? fresh.scopes : credentials.scopes || [],
    accountIdentifier: credentials.accountIdentifier || null, additionalData: credentials.additionalData || {} };
  try { await storeSocialMediaCredentials(env, userId, platform, merged); }
  catch { await record('failed', 'credential_save_failed'); return credentials; }
  await record('refreshed', null, merged.refreshToken !== credentials.refreshToken);
  return merged;
}

/**
 * Delete credentials for a platform
 */
async function deleteSocialMediaCredentials(env, userId, platform) {
  if (!userId || !platform) {
    throw new Error('User ID and platform are required');
  }

  const { rest } = require('./supabaseRest');

  return rest(
    env,
    'DELETE',
    `/social_media_credentials?user_id=eq.${userId}&platform=eq.${platform.toLowerCase()}`,
  );
}

/**
 * List all connected platforms for a user
 */
async function listConnectedPlatforms(env, userId) {
  if (!userId) {
    throw new Error('User ID is required');
  }

  const { rest } = require('./supabaseRest');

  const records = await rest(env, 'GET', `/social_media_credentials?user_id=eq.${userId}`);

  return (records || []).map((record) => ({
    platform: record.platform,
    accountIdentifier: record.account_identifier,
    expiresAt: record.expires_at,
    scopes: record.scopes ? record.scopes.split(',') : [],
    connectedAt: record.created_at,
    lastRefreshed: record.updated_at,
  }));
}

module.exports = {
  storeSocialMediaCredentials,
  getSocialMediaCredentials,
  listSocialMediaCredentials,
  listYouTubeChannels,
  deleteSocialMediaCredentials,
  refreshCredentialsIfNeeded,
  writeTokenRefreshLog,
  listConnectedPlatforms,
};

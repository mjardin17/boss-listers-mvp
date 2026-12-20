// lib/supabaseCredentials.js
// Supabase-backed credential storage with encryption

const tokenManager = require('./tokenManager');

/**
 * Store social media credentials for a user after OAuth callback
 */
async function storeSocialMediaCredentials(env, userId, platform, oauthData) {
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

  return tokenManager.storeCredentials(env, userId, platform, credentialData);
}

/**
 * Retrieve and decrypt credentials for a platform
 */
async function getSocialMediaCredentials(env, userId, platform) {
  if (!userId) {
    throw new Error('User ID is required');
  }

  if (!platform) {
    throw new Error('Platform is required');
  }

  return tokenManager.getCredentials(env, userId, platform);
}

/**
 * Refresh credentials if expired
 * Returns updated credentials or null if refresh not supported
 */
async function writeTokenRefreshLog(env, row) {
  const { rest } = require('./supabaseRest');
  try {
    await rest(env, 'POST', '/token_refresh_log', {
      user_id: row.userId,
      platform: row.platform,
      outcome: row.outcome,
      reason_code: row.reasonCode || null,
      refresh_token_rotated: row.refreshTokenRotated === true,
      checked_at: new Date(row.now || Date.now()).toISOString(),
    }, { Prefer: 'return=representation' });
  } catch {
    // Logging must not expose upstream responses or block a live connection check.
  }
}

/** Refresh tokens within three days of expiry, persisting rotated credentials before returning. */
async function refreshCredentialsIfNeeded(env, userId, platform, { now = Date.now(), refreshWindowMs = 3 * 86400000, auth = require('./socialMediaAuth'), log = writeTokenRefreshLog } = {}) {
  const credentials = await getSocialMediaCredentials(env, userId, platform);
  if (!credentials) return null;
  const expiresAt = Number(credentials.expiresAt || 0);
  if (!expiresAt || expiresAt > now + refreshWindowMs) {
    await log(env, { userId, platform, outcome: 'not_due', now });
    return credentials;
  }
  const normalized = String(platform).toLowerCase();
  const refreshGrant = [ 'instagram', 'threads', 'facebook' ].includes(normalized)
    ? credentials.accessToken
    : credentials.refreshToken;
  if (!refreshGrant) {
    await log(env, { userId, platform, outcome: 'needs_reconnect', reasonCode: 'refresh_token_missing', now });
    return credentials;
  }

  let refreshed;
  try { refreshed = await auth.refreshAccessToken(platform, refreshGrant, { env, now: () => now }); }
  catch { refreshed = null; }
  if (!refreshed?.accessToken) {
    await log(env, { userId, platform, outcome: 'failed', reasonCode: 'refresh_rejected', now });
    return credentials;
  }

  const updated = {
    ...credentials,
    ...refreshed,
    // Retain identifiers and provider metadata omitted by a token endpoint.
    accountIdentifier: credentials.accountIdentifier,
    additionalData: credentials.additionalData || {},
    scopes: refreshed.scopes || credentials.scopes || [],
    refreshToken: refreshed.refreshToken || credentials.refreshToken,
  };
  try {
    await storeSocialMediaCredentials(env, userId, platform, updated);
  } catch {
    await log(env, { userId, platform, outcome: 'failed', reasonCode: 'credential_save_failed', now });
    throw new Error('Refreshed credentials could not be saved. Reconnect may be needed.');
  }
  await log(env, {
    userId, platform, outcome: 'refreshed',
    refreshTokenRotated: Boolean(refreshed.refreshToken && refreshed.refreshToken !== credentials.refreshToken), now,
  });
  return updated;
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
  refreshCredentialsIfNeeded,
  writeTokenRefreshLog,
  deleteSocialMediaCredentials,
  listConnectedPlatforms,
};

// The signed-in user's connected social account, read from the encrypted
// social_media_credentials row. Refreshes the access token when it is about
// to expire. The token never leaves the server.

const { refreshCredentialsIfNeeded } = require("./supabaseCredentials");

function credentialEnv() {
  return {
    SUPABASE_URL: process.env.SUPABASE_URL,
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
    SECRET_KEY: process.env.SECRET_KEY,
  };
}

/**
 * @param {string} userId
 * @param {string} platform
 * @returns {Promise<{ accessToken: string, additionalData: object, accountIdentifier: string|null }|null>}
 */
async function getConnectedAccount(userId, platform, { refresh = refreshCredentialsIfNeeded } = {}) {
  if (!userId || !platform) return null;
  const creds = await refresh(credentialEnv(), userId, platform);
  if (!creds || !creds.accessToken) return null;
  if (creds.expiresAt && creds.expiresAt <= Date.now()) return null;
  return creds;
}

module.exports = { getConnectedAccount };

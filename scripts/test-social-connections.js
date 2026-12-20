const test = require('node:test');
const assert = require('node:assert/strict');
const { runScheduledSocialChecks, SOCIAL_PLATFORMS } = require('../lib/socialConnectionMonitor');
const { refreshCredentialsIfNeeded } = require('../lib/supabaseCredentials');
const { refreshAccessToken } = require('../lib/socialMediaAuth');
const { decryptToken } = require('../lib/tokenManager');

const ENV = { SUPABASE_URL: 'https://db.test', SUPABASE_SERVICE_ROLE_KEY: 'service-test', SECRET_KEY: 'test-secret', PLATFORM_OWNER_TENANT_ID: 'tenant-test', TIKTOK_CLIENT_ID: 'client-test', TIKTOK_CLIENT_SECRET: 'client-secret-test' };
const json = (data, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => data, text: async () => '' });

test('scheduled social check marks an expired login red instead of stale/cannot_check', async () => {
  const health = [];
  const result = await runScheduledSocialChecks({
    env: ENV,
    now: 2_000_000_000_000,
    restImpl: async (_env, method, path) => method === 'GET' && path.startsWith('/social_media_credentials')
      ? [{ user_id: 'user-test', platform: 'twitter' }]
      : [],
    getCredentials: async () => ({ accessToken: 'fake-access', refreshToken: 'fake-refresh', expiresAt: 1_999_000_000_000 }),
    refresh: async () => ({ accessToken: 'fake-access', refreshToken: 'fake-refresh', expiresAt: 1_999_000_000_000 }),
    profileFetchers: { twitter: async () => { const e = new Error('HTTP 401 unauthorized'); e.statusCode = 401; throw e; } },
    saveHealth: async (row) => health.push(row),
  });
  assert.equal(result.ok, true);
  assert.equal(result.results.find((row) => row.platform === 'twitter').status, 'needs_reconnect');
  assert.equal(health.find((row) => row.platform === 'social-twitter').status, 'needs_reconnect');
  assert.equal(result.results.length, SOCIAL_PLATFORMS.length);
});

test('refresh persists a newly rotated refresh token and logs a safe outcome', async () => {
  const originalFetch = global.fetch;
  const requests = [];
  const original = { accessToken: 'old-access', refreshToken: 'old-refresh', expiresAt: 1_000, scopes: ['video.upload'], accountIdentifier: 'account-name' };
  global.fetch = async (url, options = {}) => {
    requests.push({ url: String(url), options });
    if (String(url).includes('/rest/v1/social_media_credentials?')) {
      if (options.method === 'GET') return json([{ user_id: 'user-test', platform: 'tiktok', encrypted_credentials: require('../lib/tokenManager').encryptToken(JSON.stringify(original), ENV.SECRET_KEY), account_identifier: 'account-name', scopes: 'video.upload', expires_at: new Date(original.expiresAt).toISOString(), created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' }]);
      return json([]);
    }
    if (String(url).includes('/rest/v1/token_refresh_log')) return json([]);
    if (options.method === 'PATCH' && String(url).includes('/rest/v1/social_media_credentials')) return json([]);
    if (String(url).includes('open.tiktokapis.com')) return json({ access_token: 'new-access', refresh_token: 'rotated-refresh', expires_in: 86400, scope: 'video.upload' });
    throw new Error('unexpected test request');
  };
  try {
    const result = await refreshCredentialsIfNeeded(ENV, 'user-test', 'tiktok', { now: 2_000_000, refreshWindowMs: 3_000_000 });
    assert.equal(result.accessToken, 'new-access');
    assert.equal(result.refreshToken, 'rotated-refresh');
    const patch = requests.find((r) => r.options.method === 'PATCH');
    assert.ok(patch, 'updated encrypted credential row is saved');
    const payload = JSON.parse(patch.options.body);
    const decoded = JSON.parse(decryptToken(payload.encrypted_credentials, ENV.SECRET_KEY));
    assert.equal(decoded.refreshToken, 'rotated-refresh');
    assert.equal(decoded.accountIdentifier, 'account-name');
    const log = requests.find((r) => r.url.includes('/token_refresh_log'));
    assert.ok(log, 'refresh outcome is written to token_refresh_log');
    const logPayload = JSON.parse(log.options.body);
    assert.equal(logPayload.outcome, 'refreshed');
    assert.equal(logPayload.refresh_token_rotated, true);
    assert.equal(JSON.stringify(payload).includes('rotated-refresh'), false); // persisted credential payload contains ciphertext only
    assert.equal(JSON.stringify(logPayload).includes('rotated-refresh'), false);
  } finally {
    global.fetch = originalFetch;
  }
});

test('all eight posting-account refreshers call their provider and retain any rotated refresh token', async () => {
  const config = {
    tiktok: ['https://open.tiktokapis.com/v2/oauth/token/', { TIKTOK_CLIENT_ID: 'id', TIKTOK_CLIENT_SECRET: 'secret' }],
    twitter: ['https://api.twitter.com/2/oauth2/token', { TWITTER_CLIENT_ID: 'id', TWITTER_CLIENT_SECRET: 'secret' }],
    youtube: ['https://oauth2.googleapis.com/token', { YOUTUBE_CLIENT_ID: 'id', YOUTUBE_CLIENT_SECRET: 'secret' }],
    threads: ['https://graph.threads.net/refresh_access_token?', { THREADS_APP_ID: 'id', THREADS_APP_SECRET: 'secret' }],
    linkedin: ['https://www.linkedin.com/oauth/v2/accessToken', { LINKEDIN_CLIENT_ID: 'id', LINKEDIN_CLIENT_SECRET: 'secret' }],
    pinterest: ['https://api-sandbox.pinterest.com/v5/oauth/token', { PINTEREST_APP_ID: 'id', PINTEREST_APP_SECRET: 'secret' }],
    instagram: ['https://graph.instagram.com/refresh_access_token?', {}],
    facebook: ['https://graph.facebook.com/v18.0/oauth/access_token', { FB_APP_ID: 'id', FB_APP_SECRET: 'secret' }],
  };
  for (const [platform, [expectedUrl, appEnv]] of Object.entries(config)) {
    let called;
    const refreshed = await refreshAccessToken(platform, 'refresh-value', {
      env: appEnv,
      now: () => 10_000,
      fetchImpl: async (url, options) => {
        called = { url: String(url), options };
        return json({ access_token: 'fresh-value', refresh_token: 'rotated-value', expires_in: 3600 });
      },
    });
    assert.ok(refreshed?.accessToken, `${platform} should return a fresh access token`);
    assert.ok(called.url.startsWith(expectedUrl), `${platform} calls its provider refresh endpoint`);
    assert.equal(refreshed.refreshToken, 'rotated-value', `${platform} captures a provider-rotated refresh token`);
  }
});

test('the specified unused marketplaces remain explicitly not-used in the Connections UI', () => {
  const page = require('node:fs').readFileSync(require('node:path').join(__dirname, '../pages/connected-accounts.js'), 'utf8');
  assert.match(page, /\["amazon", "etsy", "tiktok-shop"\]\.includes\(id\)/);
  assert.match(page, /status: "not_used"/);
  assert.match(page, /label: "Not used"/);
});

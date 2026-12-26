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
    runPostingChecks: async () => ({ ok: true, checked: 0, results: [] }),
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
    pinterest: ['https://api.pinterest.com/v5/oauth/token', { PINTEREST_APP_ID: 'id', PINTEREST_APP_SECRET: 'secret' }],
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
  assert.match(page, /Connected, thanks!/);
  assert.match(page, /Last real/);
  // Key Keeper Step 5: plain statuses are Working / Needs sign-in / Not used;
  // an expiring login reads Working and its row still carries the expiry warning.
  assert.match(page, /label: "Working"/);
  assert.match(page, /Expires \{daysLeft/);
});

test('autoReconnect refreshes all 8 posting accounts, saves rotated refresh tokens immediately, resolves owner userId, and logs to token_refresh_log without secrets', async () => {
  const { refresh, SOCIAL_PLATFORMS } = require('../lib/buddy/autoReconnect');
  const NOW = Date.parse('2026-12-23T12:00:00.000Z');
  const log = [];
  const status = [];
  const db = {
    from(table) {
      const builder = {
        select() { return builder; },
        eq() { return builder; },
        gte() { return builder; },
        limit() {
          if (table === 'tenant_members') return Promise.resolve({ data: [{ user_id: 'owner-user-1' }], error: null });
          return Promise.resolve({ data: [], error: null });
        },
        insert(row) { log.push(row); return { data: row, error: null }; },
        upsert(rows) { status.push(...rows); return { data: rows, error: null }; },
        then(resolve) { resolve({ data: [], error: null }); },
      };
      return builder;
    },
  };
  const socialSeven = SOCIAL_PLATFORMS.filter((p) => p !== 'pinterest');
  const stored = [];
  const social = {
    listConnectedPlatforms: async () => socialSeven.map((platform) => ({ platform })),
    getCredentials: async (_env, _uid, platform) => ({
      accessToken: `old-access-${platform}`,
      refreshToken: platform === 'instagram' ? null : `old-refresh-${platform}`,
      expiresAt: NOW + 60 * 60 * 1000, // 1 hour left (within 3-day refresh window)
      scopes: ['write'],
      accountIdentifier: `@${platform}`,
    }),
    storeCredentials: async (_env, _uid, platform, merged) => { stored.push({ platform, merged }); },
  };
  let pinterestRefreshed = false;
  const pinterest = {
    getCredentials: async () => ({
      accessToken: 'old-pin-access',
      refreshToken: 'old-pin-refresh',
      expiresAt: NOW + 60 * 60 * 1000,
      refreshTokenExpiresAt: NOW + 300 * 86400000,
    }),
    refreshIfNeeded: async () => {
      pinterestRefreshed = true;
      return {
        accessToken: 'new-pin-access',
        refreshToken: 'rotated-pin-refresh',
        expiresAt: NOW + 30 * 86400000,
        refreshTokenExpiresAt: NOW + 365 * 86400000,
      };
    },
  };
  const out = await refresh(db, 'tenant-owner-1', {
    now: NOW,
    sleep: async () => {},
    platforms: [],
    social,
    pinterest,
    socialRefresh: async (platform) => ({
      ok: true,
      token: {
        accessToken: `new-access-${platform}`,
        refreshToken: platform === 'youtube' ? null : `rotated-refresh-${platform}`,
        expiresIn: 7200,
        expiresAt: NOW + 7200 * 1000,
        scopes: ['write'],
      },
    }),
    env: ENV,
  });

  assert.equal(out.fixed.length, 8);
  assert.equal(pinterestRefreshed, true);
  assert.equal(stored.length, 7);
  // TikTok and X rotated refresh tokens saved immediately
  assert.equal(stored.find((s) => s.platform === 'tiktok').merged.refreshToken, 'rotated-refresh-tiktok');
  assert.equal(stored.find((s) => s.platform === 'twitter').merged.refreshToken, 'rotated-refresh-twitter');
  // YouTube preserves prior refresh token when Google omits a new one
  assert.equal(stored.find((s) => s.platform === 'youtube').merged.refreshToken, 'old-refresh-youtube');
  // Instagram self-refreshes even when refreshToken was initially null
  assert.equal(stored.find((s) => s.platform === 'instagram').merged.refreshToken, 'rotated-refresh-instagram');
  // Every platform logged to token_refresh_log with no secret values
  assert.equal(log.length, 8);
  assert.ok(log.every((row) => row.outcome === 'refreshed'));
  const serialized = JSON.stringify({ out, log, status });
  assert.equal(serialized.includes('rotated-refresh-'), false);
  assert.equal(serialized.includes('new-access-'), false);
  assert.equal(serialized.includes('rotated-pin-refresh'), false);
});

test('phone alerts send once per problem, again if worse, fixed on recovery, and never alert for Amazon/Etsy/TikTok Shop', async () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const { sendConnectionKeeperPhoneAlerts } = require('../lib/connectionKeeperAlerts');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'keeper-phone-alerts-'));
  const filePath = path.join(dir, 'checker-alert-state.json');
  const sentEmails = [];
  const alertEnv = {
    RESEND_API_KEY: 'test-resend-key',
    STOCK_ALERT_FROM_EMAIL: 'alerts@example.test',
    CHECKER_ALERT_EMAIL: 'josh@example.test',
    APP_URL: 'https://boss.example.test',
  };
  const fetchImpl = async (_url, options) => {
    sentEmails.push(JSON.parse(options.body));
    return { ok: true, status: 200 };
  };

  try {
    // 1. Unused marketplaces (Amazon, Etsy, TikTok Shop) are never alerted even if broken
    const unused = await sendConnectionKeeperPhoneAlerts([
      { id: 'amazon', label: 'Amazon', status: 'broken' },
      { id: 'etsy', label: 'Etsy', status: 'expired' },
      { id: 'tiktok-shop', label: 'TikTok Shop', status: 'broken' },
    ], { env: alertEnv, filePath, fetchImpl });
    assert.equal(sentEmails.length, 0);
    assert.deepEqual(unused.skipped, ['amazon', 'etsy', 'tiktok-shop']);

    // 2. 3-day early warning sends once; repeat stays quiet
    await sendConnectionKeeperPhoneAlerts([{ id: 'social-pinterest', label: 'Pinterest', status: 'expiring_soon', daysLeft: 2 }], { env: alertEnv, filePath, fetchImpl });
    await sendConnectionKeeperPhoneAlerts([{ id: 'social-pinterest', label: 'Pinterest', status: 'expiring_soon', daysLeft: 2 }], { env: alertEnv, filePath, fetchImpl });
    assert.equal(sentEmails.length, 1);
    assert.match(sentEmails[0].text, /https:\/\/boss\.example\.test\/key-station\?site=pinterest&mode=reconnect/);

    // 3. Escalating from warning to broken sends again; same broken repeats stay quiet
    await sendConnectionKeeperPhoneAlerts([{ id: 'social-pinterest', label: 'Pinterest', status: 'broken' }], { env: alertEnv, filePath, fetchImpl });
    await sendConnectionKeeperPhoneAlerts([{ id: 'social-pinterest', label: 'Pinterest', status: 'broken' }], { env: alertEnv, filePath, fetchImpl });
    assert.equal(sentEmails.length, 2);

    // 4. Escalating to missing_scope (severity 4 > 3) sends again
    await sendConnectionKeeperPhoneAlerts([{ id: 'social-pinterest', label: 'Pinterest', status: 'missing_scope' }], { env: alertEnv, filePath, fetchImpl });
    assert.equal(sentEmails.length, 3);

    // 5. Recovery sends "working again" once; subsequent healthy checks stay quiet
    await sendConnectionKeeperPhoneAlerts([{ id: 'social-pinterest', label: 'Pinterest', status: 'ok' }], { env: alertEnv, filePath, fetchImpl });
    await sendConnectionKeeperPhoneAlerts([{ id: 'social-pinterest', label: 'Pinterest', status: 'ok' }], { env: alertEnv, filePath, fetchImpl });
    assert.equal(sentEmails.length, 4);
    assert.match(sentEmails[3].subject, /working again/i);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('stale checks are flagged red and Pinterest reads store first with PINTEREST_TOKEN fallback', async () => {
  const { isConnectionCheckStale } = require('../lib/connectionKeeper');
  const { resolvePinterestCredentials } = require('../lib/pinterestTenant');
  const { checkSocialAccount } = require('../lib/socialAccountHealth');
  const { PinterestShopConnector } = require('../lib/channels/PinterestShopConnector');

  const now = Date.parse('2026-12-23T12:00:00.000Z');
  assert.equal(isConnectionCheckStale('2026-12-15T12:00:00.000Z', now), true);
  assert.equal(isConnectionCheckStale(null, now), true);
  assert.equal(isConnectionCheckStale('2026-12-23T11:30:00.000Z', now), false);

  // Legacy PINTEREST_TOKEN fallback works when no tenant store is configured
  const fallback = await resolvePinterestCredentials('tenant-1', { env: { PINTEREST_TOKEN: 'legacy-pin-token', PINTEREST_BOARD_ID: '123456' } });
  assert.equal(fallback.source, 'env');
  assert.equal(fallback.envKey, 'PINTEREST_TOKEN');
  assert.equal(fallback.boardId, '123456');

  // Dry-run listing uses fallback token & board without posting live
  const connector = new PinterestShopConnector();
  const dry = await connector.createListing(
    { title: 'Vintage Mug', image_url: 'https://images.example.test/mug.jpg', url: 'https://shop.example.test/mug' },
    { dryRun: true, env: { PINTEREST_TOKEN: 'legacy-pin-token', PINTEREST_BOARD_ID: '123456' } },
  );
  assert.equal(dry.ok, true);
  assert.equal(dry.payload.board_id, '123456');

  // Store credentials take priority and surface 3-day early expiry warning
  const expiring = await checkSocialAccount('pinterest', {
    tenantId: 'tenant-1',
    now,
    pinterestStore: {
      refreshPinterestCredentialsIfNeeded: async () => ({
        accessToken: 'store-pin-access',
        refreshToken: 'store-pin-refresh',
        expiresAt: now + 20 * 86400000,
        refreshTokenExpiresAt: now + 2 * 86400000,
        apiEnvironment: 'standard',
        accountIdentifier: '@bosslisters',
      }),
      pinterestEnvironment: () => ({ mode: 'standard', apiBase: 'https://api.pinterest.com/v5' }),
      pinterestProfile: async () => ({ username: 'bosslisters', id: 'p-1' }),
    },
  });
  assert.equal(expiring.status, 'expiring_soon');
  assert.equal(expiring.daysLeft, 2);
});

test('last real post proof aggregates real listings/posts, filters Charizard 4/130, and flags 3-day expiries', () => {
  const { buildLastPostProof, buildTokenExpirySummary } = require('../lib/connectionProof');
  const proof = buildLastPostProof({
    marketplaceListings: [
      { marketplace: 'ebay', status: 'active', listing_id: '123456789012', posted_at: '2026-12-20T10:00:00Z', title: 'Pikachu Holo' },
      { marketplace: 'ebay', status: 'active', listing_id: '999999999999', posted_at: '2026-12-22T10:00:00Z', title: 'Base Set 2 Charizard 4/130' },
    ],
    itemFollowers: [
      { sku: 'SKU-1', title: 'Pikachu Holo', steps: [{ key: 'social:tiktok', status: 'done', url: 'https://www.tiktok.com/@boss/video/1', updatedAt: '2026-12-21T15:00:00Z' }] },
    ],
    promotionRuns: [
      { sku: 'SKU-1', status: 'completed', created_at: '2026-12-22T09:00:00Z', results: { pinterest: { success: true, pinId: '77777777', url: 'https://www.pinterest.com/pin/77777777/' } } },
    ],
  });
  assert.equal(proof.ebay.url, 'https://www.ebay.com/itm/123456789012');
  assert.equal(proof.ebay.title, 'Pikachu Holo');
  assert.equal(proof['social-tiktok'].url, 'https://www.tiktok.com/@boss/video/1');
  assert.equal(proof.pinterest.url, 'https://www.pinterest.com/pin/77777777/');

  const now = Date.parse('2026-12-23T00:00:00Z');
  const expiry = buildTokenExpirySummary({
    socialRows: [{ platform: 'youtube', expires_at: '2026-12-25T00:00:00Z' }],
    pinterestRow: { expires_at: '2027-01-20T00:00:00Z' },
    now,
  });
  assert.equal(expiry['social-youtube'].expiringSoon, true);
  assert.equal(expiry['social-youtube'].daysLeft, 2);
  assert.equal(expiry.pinterest.expiringSoon, false);
});

test('connectionKeeper reports Amazon, Etsy, and TikTok Shop as not_used instead of broken', async () => {
  const { getConnectionHealth } = require('../lib/connectionKeeper');
  const health = await getConnectionHealth('tenant-test', {}, null, { persist: false, includeSocial: false });
  for (const id of ['amazon', 'etsy', 'tiktok-shop']) {
    const row = health.channels.find((c) => c.id === id);
    assert.equal(row.status, 'not_used', `${id} must be not_used`);
    assert.equal(health.alerts.some((a) => a.id === id), false, `${id} must never alert`);
  }
});

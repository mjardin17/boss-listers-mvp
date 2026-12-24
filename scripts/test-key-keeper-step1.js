"use strict";
// Key Keeper Step 1 — fake HTTP only. No real network, no real secrets, nothing
// posts: every request in these tests is answered in memory and any unexpected
// URL throws, so a posting call would fail the suite immediately.
const test = require("node:test");
const assert = require("node:assert/strict");

const { refresh, morningLine, SOCIAL_PLATFORMS } = require("../lib/buddy/autoReconnect");
const socialAuth = require("../lib/socialMediaAuth");
const { keyHealth, getConnectionHealth } = require("../lib/connectionKeeper");
const { snapshotRowsToAlerts } = require("../lib/connectionKeeperAlerts");
const { collectNeedsJosh } = require("../lib/buddy/needsJosh");
const { savedSettingsToken, checkSocialAccount } = require("../lib/socialAccountHealth");
const { resolvePinterestCredentials } = require("../lib/pinterestTenant");
const { encryptToken, decryptToken } = require("../lib/tokenManager");

const NOW = Date.parse("2026-12-20T06:00:00.000Z");
const HOUR = 3600 * 1000;
const DAY = 86400 * 1000;

// Fake values only — never a real credential, key or token.
const ENV = {
  SUPABASE_URL: "https://db.test",
  SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
  SECRET_KEY: "fake-encryption-key",
  PLATFORM_OWNER_TENANT_ID: "tenant-test",
  TIKTOK_CLIENT_KEY: "tiktok-client-fake",
  TIKTOK_CLIENT_SECRET: "tiktok-secret-fake",
  TWITTER_CLIENT_ID: "twitter-client-fake",
  TWITTER_CLIENT_SECRET: "twitter-secret-fake",
  YOUTUBE_CLIENT_ID: "youtube-client-fake",
  YOUTUBE_CLIENT_SECRET: "youtube-secret-fake",
  FACEBOOK_APP_ID: "facebook-app-fake",
  FACEBOOK_APP_SECRET: "facebook-secret-fake",
  LINKEDIN_CLIENT_ID: "linkedin-client-fake",
  LINKEDIN_CLIENT_SECRET: "linkedin-secret-fake",
  INSTAGRAM_CLIENT_ID: "instagram-client-fake",
  INSTAGRAM_CLIENT_SECRET: "instagram-secret-fake",
  THREADS_APP_ID: "threads-app-fake",
  THREADS_APP_SECRET: "threads-secret-fake",
  PINTEREST_APP_ID: "pinterest-app-fake",
  PINTEREST_APP_SECRET: "pinterest-secret-fake",
  PINTEREST_CLIENT_ID: "pinterest-app-fake",
  PINTEREST_CLIENT_SECRET: "pinterest-secret-fake",
  PINTEREST_API_ENV: "standard",
};

const POSTING_SOCIALS = ["tiktok", "twitter", "youtube", "threads", "linkedin", "instagram", "facebook"];

const jsonResponse = (data, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => data,
  text: async () => JSON.stringify(data),
});

/** Supabase-shaped fake for token_refresh_log and connection_keeper_status. */
function fakeDb() {
  const state = { log: [], status: [] };
  return {
    state,
    from(table) {
      const builder = {
        table,
        filters: [],
        select() {
          return builder;
        },
        eq(column, value) {
          builder.filters.push((row) => row[column] === value);
          return builder;
        },
        gte() {
          return builder;
        },
        insert(row) {
          state.log.push({ ...row });
          return { data: row, error: null };
        },
        upsert(rows) {
          for (const row of rows) {
            const at = state.status.findIndex((existing) => existing.id === row.id);
            if (at >= 0) state.status[at] = { ...state.status[at], ...row };
            else state.status.push({ ...row });
          }
          return { data: rows, error: null };
        },
        then(resolve) {
          const matched = state[builder.table === "token_refresh_log" ? "log" : "status"].filter((row) =>
            builder.filters.every((f) => f(row)),
          );
          resolve({ data: matched.map((row) => ({ ...row })), error: null });
        },
      };
      return builder;
    },
  };
}

function credentialRow(platform, { expiresAt, refreshToken = `old-${platform}-refresh` } = {}) {
  const stored = {
    accessToken: `old-${platform}-access`,
    refreshToken,
    expiresAt,
    scopes: ["scope.a"],
    accountIdentifier: "@fake-shop",
  };
  return {
    user_id: "user-test",
    platform,
    encrypted_credentials: encryptToken(JSON.stringify(stored), ENV.SECRET_KEY),
    account_identifier: "@fake-shop",
    scopes: "scope.a",
    expires_at: new Date(expiresAt).toISOString(),
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
  };
}

const pinterestStored = (expiresAt) => ({
  accessToken: "old-pinterest-access",
  refreshToken: "old-pinterest-refresh",
  expiresAt,
  refreshTokenExpiresAt: NOW + 200 * DAY,
  scopes: ["boards:read", "pins:write"],
  accountIdentifier: "@fake-shop",
  apiEnvironment: "standard",
  connectedBy: "user-test",
});

function pinterestRow(expiresAt) {
  return {
    tenant_id: "tenant-test",
    connected_by: "user-test",
    encrypted_credentials: encryptToken(JSON.stringify(pinterestStored(expiresAt)), ENV.SECRET_KEY),
    account_identifier: "@fake-shop",
    scopes: "boards:read,pins:write",
    expires_at: new Date(expiresAt).toISOString(),
    api_environment: "standard",
  };
}

/** Provider replies: every token endpoint answers with a rotated refresh token. */
const PROVIDERS = [
  { match: "open.tiktokapis.com", body: { access_token: "new-tiktok-access", refresh_token: "new-tiktok-refresh", expires_in: 3600, scope: "video.publish" } },
  { match: "api.twitter.com/2/oauth2/token", body: { access_token: "new-twitter-access", refresh_token: "new-twitter-refresh", expires_in: 7200, scope: "tweet.write offline.access" } },
  { match: "oauth2.googleapis.com", body: { access_token: "new-youtube-access", refresh_token: "new-youtube-refresh", expires_in: 3600, scope: "https://www.googleapis.com/auth/youtube.upload" } },
  { match: "graph.facebook.com", body: { access_token: "new-facebook-access", refresh_token: "new-facebook-refresh", expires_in: 5184000, scope: "pages_manage_posts" } },
  { match: "www.linkedin.com", body: { access_token: "new-linkedin-access", refresh_token: "new-linkedin-refresh", expires_in: 3600, scope: "w_member_social" } },
  { match: "graph.instagram.com/refresh_access_token", body: { access_token: "new-instagram-access", expires_in: 3600 } },
  { match: "graph.threads.net/refresh_access_token", body: { access_token: "new-threads-access", expires_in: 3600 } },
  { match: "api.pinterest.com/v5/oauth/token", body: { access_token: "new-pinterest-access", refresh_token: "new-pinterest-refresh", expires_in: 2592000, refresh_token_expires_in: 31536000, scope: "boards:read pins:write" } },
];

/**
 * The one fake HTTP layer: Supabase REST + the provider token endpoints.
 * Anything else throws, so no test can ever post to a real site.
 */
function fakeHttp({ socialRows = [], pinterest = null, providers = PROVIDERS, requests = [] } = {}) {
  const store = { social: socialRows.map((row) => ({ ...row })), pinterest: pinterest ? { ...pinterest } : null, saves: [] };
  const handler = async (url, options = {}) => {
    const target = String(url);
    const method = String(options.method || "GET").toUpperCase();
    requests.push({ url: target, method });
    if (target.includes("/rest/v1/social_media_credentials")) {
      const body = options.body ? JSON.parse(options.body) : null;
      if (method === "GET") {
        const platform = target.match(/platform=eq\.([a-z-]+)/)?.[1] || null;
        const rows = platform ? store.social.filter((row) => row.platform === platform) : store.social;
        return jsonResponse(rows.map((row) => ({ ...row })));
      }
      if (method === "PATCH" || method === "POST") {
        store.saves.push({ table: "social_media_credentials", platform: body.platform, body });
        const at = store.social.findIndex((row) => row.platform === body.platform);
        if (at >= 0) store.social[at] = { ...store.social[at], ...body };
        else store.social.push({ ...body });
        return jsonResponse([body]);
      }
    }
    if (target.includes("/rest/v1/pinterest_connections")) {
      const body = options.body ? JSON.parse(options.body) : null;
      if (method === "GET") return jsonResponse(store.pinterest ? [{ ...store.pinterest }] : []);
      store.saves.push({ table: "pinterest_connections", platform: "pinterest", body });
      store.pinterest = { ...(store.pinterest || {}), ...body };
      return jsonResponse([body]);
    }
    if (target.includes("/rest/v1/token_refresh_log")) return jsonResponse([]);
    for (const provider of providers) {
      if (target.includes(provider.match)) return jsonResponse(provider.body, provider.status || 200);
    }
    throw new Error(`unexpected request in test (nothing is allowed to post): ${method} ${target}`);
  };
  return { handler, store, requests };
}

/** Supabase REST reads the global fetch, so the fake HTTP layer answers both. */
async function withHttp(handler, run) {
  const originalFetch = global.fetch;
  global.fetch = handler;
  try {
    return await run();
  } finally {
    global.fetch = originalFetch;
  }
}

const storedSecret = (store, platform) => {
  const saved = [...store.saves].reverse().find((save) => save.platform === platform);
  assert.ok(saved, `${platform} credentials must be saved`);
  return JSON.parse(decryptToken(saved.body.encrypted_credentials, ENV.SECRET_KEY));
};

test("every social refresher saves its rotated refresh token through the real credential store", async () => {
  for (const platform of [...POSTING_SOCIALS, "pinterest"]) {
    const http = fakeHttp({
      socialRows: platform === "pinterest" ? [] : [credentialRow(platform, { expiresAt: NOW + 2 * DAY })],
      pinterest: platform === "pinterest" ? pinterestRow(NOW + 2 * DAY) : null,
    });
    const out = await socialAuth.refreshAccessTokenDetailed(platform, `old-${platform}-refresh`, {
      env: ENV,
      now: NOW,
      fetchImpl: http.handler,
    });
    assert.equal(out.ok, true, `${platform} refresher answered ok`);
    assert.ok(out.token.accessToken, `${platform} returned a new access token`);

    const db = fakeDb();
    const report = await withHttp(http.handler, () =>
      refresh(db, "tenant-test", {
        env: ENV,
        userId: "user-test",
        now: NOW,
        request: http.handler,
        connectors: {},
        sleep: () => Promise.resolve(),
        socialPlatforms: platform === "pinterest" ? ["pinterest"] : [platform],
        platforms: [],
      }),
    );

    const fixed = report.fixed.find((entry) => entry.platform === `social-${platform}`);
    assert.ok(fixed, `${platform} was auto-refreshed before expiry`);
    assert.match(fixed.reason, /refreshed|refreshed before expiry/i);
    if (["tiktok", "twitter", "pinterest"].includes(platform)) {
      assert.equal(fixed.rotated, true, `${platform} rotated its refresh token`);
      assert.match(fixed.reason, /rotated refresh token saved/);
    }

    const saved = storedSecret(http.store, platform);
    assert.ok(saved.accessToken.startsWith("new-"), `${platform} saved the new access token`);
    assert.equal(
      saved.refreshToken,
      out.token.refreshToken,
      `${platform} saved the rotated refresh token immediately in the existing credential store`,
    );
    if (["tiktok", "twitter", "pinterest"].includes(platform)) {
      assert.notEqual(saved.refreshToken, `old-${platform}-refresh`);
    }

    const logged = db.state.log.filter((row) => row.platform === `social-${platform}`);
    assert.equal(logged.length, 1, `${platform} wrote exactly one token_refresh_log row`);
    assert.equal(logged[0].outcome, "refreshed");
    assert.ok(logged[0].reason.length > 0);
    assert.equal(db.state.status.find((row) => row.id === `social-${platform}`).status, "ok");
    assert.equal(report.consent.length, 0);
    assert.equal(report.transient.length, 0);
  }
});

test("one scheduled pass refreshes every posting account on the daily schedule", async () => {
  const requests = [];
  const http = fakeHttp({
    socialRows: POSTING_SOCIALS.map((platform) => credentialRow(platform, { expiresAt: NOW + 2 * DAY })),
    pinterest: pinterestRow(NOW + 2 * DAY),
    requests,
  });
  const db = fakeDb();
  const report = await withHttp(http.handler, () =>
    refresh(db, "tenant-test", {
      env: ENV,
      userId: "user-test",
      now: NOW,
      request: http.handler,
      connectors: {},
      sleep: () => Promise.resolve(),
      platforms: [],
    }),
  );

  assert.deepEqual(
    report.fixed.map((entry) => entry.platform).sort(),
    SOCIAL_PLATFORMS.map((id) => `social-${id}`).sort(),
    "all eight posting accounts refreshed in one pass",
  );
  assert.equal(db.state.log.filter((row) => row.outcome === "refreshed").length, 8);
  assert.equal(db.state.status.filter((row) => row.status === "ok").length, 8);
  assert.equal(http.store.saves.length, 8, "each refreshed account was saved in the credential store");
  assert.equal(report.consent.length, 0);
  assert.equal(report.transient.length, 0);
  assert.match(morningLine(report), /Auto-reconnect fixed 8 connections/);
  // Only the credential store and the token endpoints were called: nothing posted.
  for (const request of requests) {
    assert.ok(
      request.url.includes("/rest/v1/") || PROVIDERS.some((provider) => request.url.includes(provider.match)),
      `unexpected non-token request: ${request.method} ${request.url}`,
    );
  }
});

test("a login with plenty of token left is left alone and never refreshed early for nothing", async () => {
  const requests = [];
  const http = fakeHttp({
    socialRows: [credentialRow("twitter", { expiresAt: NOW + 30 * DAY })],
    pinterest: pinterestRow(NOW + 30 * DAY),
    requests,
  });
  const db = fakeDb();
  const report = await withHttp(http.handler, () =>
    refresh(db, "tenant-test", {
      env: ENV,
      userId: "user-test",
      now: NOW,
      request: http.handler,
      connectors: {},
      sleep: () => Promise.resolve(),
      platforms: [],
    }),
  );
  assert.equal(report.fixed.length, 0);
  assert.equal(report.skipped.filter((entry) => /still has over a day of token left/.test(entry.reason)).length, 2);
  assert.equal(http.store.saves.length, 0);
  assert.equal(
    requests.some((request) => PROVIDERS.some((provider) => request.url.includes(provider.match))),
    false,
    "no provider was called when nothing was due",
  );
});

test("YouTube invalid_grant is explained in plain words about Testing mode", async () => {
  const http = fakeHttp({
    socialRows: [credentialRow("youtube", { expiresAt: NOW + 2 * DAY })],
    providers: [
      {
        match: "oauth2.googleapis.com",
        status: 400,
        body: { error: "invalid_grant", error_description: "Token has been expired or revoked." },
      },
    ],
  });
  const out = await socialAuth.refreshAccessTokenDetailed("youtube", "old-youtube-refresh", {
    env: ENV,
    now: NOW,
    fetchImpl: http.handler,
  });
  assert.equal(out.ok, false);
  assert.equal(out.kind, "consent");
  assert.match(out.reason, /Testing mode/);
  assert.match(out.reason, /7 days/);

  const db = fakeDb();
  const report = await withHttp(http.handler, () =>
    refresh(db, "tenant-test", {
      env: ENV,
      userId: "user-test",
      now: NOW,
      request: http.handler,
      connectors: {},
      sleep: () => Promise.resolve(),
      socialPlatforms: ["youtube"],
      platforms: [],
    }),
  );
  const consent = report.consent.find((entry) => entry.platform === "social-youtube");
  assert.ok(consent, "YouTube refusal is reported");
  assert.match(consent.reason, /Google app is probably still in Testing mode/);
  assert.match(consent.reason, /reconnect YouTube once/i);
  const logged = db.state.log.find((row) => row.platform === "social-youtube");
  assert.equal(logged.outcome, "needs_consent");
  assert.match(logged.reason, /Testing mode/);
  assert.match(morningLine(report), /YouTube — YouTube refused the saved login/);
  assert.equal(db.state.status.find((row) => row.id === "social-youtube").status, "broken");
  assert.equal(http.store.saves.length, 0, "a refused login is never overwritten");
});

test("the YouTube health check says the Testing-mode sentence instead of Google's error code", async () => {
  const result = await checkSocialAccount("youtube", {
    env: ENV,
    userId: "user-test",
    now: NOW,
    live: true,
    fetchImpl: async () => {
      throw new Error("no network in this test");
    },
    credentialStore: {
      getValidSocialMediaCredentials: async () => ({ accessToken: "fake-access", refreshToken: "fake-refresh" }),
      storeSocialMediaCredentials: async () => {
        throw new Error("must not save");
      },
    },
    profileFetchers: {
      youtube: async () => {
        const error = new Error("YouTube profile fetch failed: 401");
        error.statusCode = 401;
        throw error;
      },
    },
    refreshTokenFn: async () => null,
  });
  assert.equal(result.status, "expired");
  assert.match(result.detail, /Testing mode/);
  assert.match(result.detail, /7 days/);
});

test("Amazon, Etsy and TikTok Shop are never refreshed, never broken, and shown as not used", async () => {
  const db = fakeDb();
  const touched = [];
  const connectors = Object.fromEntries(
    ["etsy", "amazon", "tiktok-shop"].map((id) => [
      id,
      {
        _getAccessToken: async () => {
          touched.push(id);
          throw new Error("HTTP 401 unauthorized");
        },
      },
    ]),
  );
  const noNetwork = async (url) => {
    throw new Error(`no network in this test: ${String(url)}`);
  };
  const report = await withHttp(noNetwork, () =>
    refresh(db, "tenant-test", {
      env: ENV,
      userId: "user-test",
      now: NOW,
      connectors,
      platforms: ["etsy", "amazon", "tiktok-shop"],
      socialPlatforms: [],
      request: noNetwork,
      sleep: () => Promise.resolve(),
    }),
  );

  assert.deepEqual(touched, [], "unused marketplaces are never even tried");
  assert.equal(report.consent.length, 0, "unused marketplaces are never flagged broken");
  assert.equal(report.transient.length, 0);
  const unusedSkips = report.skipped.filter((entry) => ["amazon", "etsy", "tiktok-shop"].includes(entry.platform));
  assert.equal(unusedSkips.length, 3, "all three unused sites are reported as not used");
  for (const entry of unusedSkips) {
    assert.equal(entry.notUsed, true);
    assert.match(entry.reason, /is not used for this workspace/);
  }
  assert.equal(db.state.log.length, 0, "no failure is logged for a site that is not used");
  assert.equal(
    db.state.status.some((row) => ["etsy", "amazon", "tiktok-shop"].includes(row.id)),
    false,
    "no broken status row is ever written for an unused site",
  );

  // The keeper itself reports them as not used, never missing and never broken.
  const health = await getConnectionHealth(null, {}, null, { persist: false, includeSocial: false });
  for (const id of ["amazon", "etsy", "tiktok-shop"]) {
    const check = health.checks.find((row) => row.id === id);
    assert.equal(check.status, "not_used", `${id} is shown as not used`);
    assert.equal(check.notUsed, true);
    assert.match(check.detail, /is not used for this workspace/);
  }
  for (const id of ["amazon-app", "etsy-app", "tiktok"]) {
    const key = keyHealth({}).find((row) => row.id === id);
    assert.equal(key.status, "not_used", `${id} app keys are not reported as missing`);
  }

  // Even an old broken snapshot row never becomes an alert.
  const alerts = snapshotRowsToAlerts([
    { id: "etsy", status: "broken" },
    { id: "amazon", status: "expired" },
    { id: "tiktok-shop", status: "broken" },
    { id: "etsy-app", status: "missing_key" },
    { id: "ebay", status: "broken" },
  ]);
  assert.deepEqual(alerts.map((alert) => alert.checkId), ["ebay"]);
});

test("what still needs Josh never asks about Amazon, Etsy or TikTok Shop", async () => {
  const rowsByTable = {
    pricing_settings: [{ tenant_id: "tenant-test" }],
    shipping_settings: [{ tenant_id: "tenant-test", daily_label_cap: 40 }],
    offer_rules: [{ sku: "mug", enabled: true }],
    products: [{ sku: "mug" }],
    connection_keeper_status: [
      { id: "etsy", status: "broken", checked_at: "2026-12-13T00:00:00Z" },
      { id: "amazon", status: "expired", checked_at: "2026-12-13T00:00:00Z" },
      { id: "tiktok-shop", status: "broken", checked_at: "2026-12-13T00:00:00Z" },
    ],
  };
  const db = {
    from(table) {
      const rows = rowsByTable[table] || [];
      const builder = {
        select: () => builder,
        limit: () => builder,
        eq: () => builder,
        then: (resolve) => resolve({ data: rows.map((row) => ({ ...row })), error: null }),
      };
      return builder;
    },
  };
  const out = await collectNeedsJosh({ db, env: {}, taskAlerts: [], syncSkipAlerts: [] });
  const text = JSON.stringify(out);
  assert.equal(/Etsy/.test(text), false, "no Etsy item");
  assert.equal(/Amazon Seller Central/.test(text), false, "no Amazon item");
  assert.equal(/TikTok Shop/.test(text), false, "no TikTok Shop item");
  assert.equal(out.counts.connection, 0, "unused sites never raise a reconnect");
});

test("Pinterest reads the credential store first and accepts the old PINTEREST_TOKEN name", async () => {
  assert.deepEqual(savedSettingsToken("pinterest", { PINTEREST_TOKEN: "legacy-fake-token" }), {
    keyName: "PINTEREST_TOKEN",
  });
  assert.deepEqual(savedSettingsToken("pinterest", { PINTEREST_ACCESS_TOKEN: "new-fake-token", PINTEREST_TOKEN: "legacy-fake-token" }), {
    keyName: "PINTEREST_ACCESS_TOKEN",
  });
  assert.equal(savedSettingsToken("pinterest", {}), null);
  // The non-existent PINTEREST_BOARD_ID env is no longer demanded by the key check.
  const pinterest = keyHealth({}).find((row) => row.id === "pinterest");
  assert.equal(pinterest.detail.includes("PINTEREST_BOARD_ID"), false);

  const fallback = await resolvePinterestCredentials("tenant-test", {
    env: { PINTEREST_TOKEN: "legacy-fake-token", PINTEREST_BOARD_ID: "123456" },
  });
  assert.equal(fallback.source, "env");
  assert.equal(fallback.envKey, "PINTEREST_TOKEN");
  assert.equal(fallback.accessToken, "legacy-fake-token");

  // A saved store connection wins over the env fallback, and refreshes itself.
  const http = fakeHttp({ pinterest: pinterestRow(NOW + 2 * DAY) });
  const stored = await withHttp(http.handler, () =>
    resolvePinterestCredentials("tenant-test", {
      env: { ...ENV, PINTEREST_TOKEN: "legacy-fake-token" },
      fetchImpl: http.handler,
      now: NOW,
    }),
  );
  assert.equal(stored.source, "store");
  assert.ok(stored.accessToken.startsWith("new-"), "the saved Pinterest login refreshed itself");
  assert.equal(stored.refreshToken, "new-pinterest-refresh");
  assert.equal(stored.boardId, null, "the board comes from the picker, not a made-up env value");
  assert.equal(JSON.stringify(stored).includes("legacy-fake-token"), false, "the store is used, not the env fallback");
});

"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { attempt, classify, morningLine, refresh } = require("../lib/buddy/autoReconnect");
const { shelflineConfig } = require("../lib/readOnlyFeed");

const NOW = Date.parse("2026-12-13T06:00:00.000Z");
const instant = () => Promise.resolve();

/** A Supabase-shaped fake: filter chains over the fixture rows. */
function fakeDb({ logRows = [], statusRows = [] } = {}) {
  const state = { log: [...logRows], status: [...statusRows] };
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
        gte(column, value) {
          builder.filters.push((row) => new Date(row[column]).getTime() >= new Date(value).getTime());
          return builder;
        },
        insert(row) {
          state.log.push(row);
          return { data: row, error: null };
        },
        upsert(rows) {
          for (const row of rows) {
            const existing = state.status.findIndex((r) => r.id === row.id);
            if (existing >= 0) state.status[existing] = { ...state.status[existing], ...row };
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

const connector = (behavior) => ({
  _getAccessToken: async () => {
    const outcome = behavior();
    if (outcome instanceof Error) throw outcome;
    return outcome;
  },
});

const socialDeps = ({ platforms = [{ platform: "youtube" }], creds = null, stored = [] } = {}) => ({
  listConnectedPlatforms: async () => platforms,
  getCredentials: async () => creds,
  storeCredentials: async (env, userId, platform, merged) => {
    stored.push({ platform, merged });
    return { ok: true };
  },
});

const ENV = {
  YOUTUBE_CLIENT_ID: "yt-id",
  YOUTUBE_CLIENT_SECRET: "yt-secret",
  APP_URL: "https://boss.example.com",
  MORNING_RUN_TIMEZONE: "America/New_York",
};

test("classify separates a revoked platform from a bad night at eBay", () => {
  assert.equal(
    classify(new Error("eBay token refresh returned HTTP 400 (invalid_grant: refresh token was revoked)"))
      .kind,
    "consent",
  );
  assert.equal(classify(new Error("This account hasn't connected Etsy yet.")).kind, "consent");
  assert.equal(
    classify(
      Object.assign(new Error("eBay did not respond within 10s while refreshing the access token"), {
        statusCode: 502,
      }),
    ).kind,
    "transient",
  );
  assert.equal(classify(new Error("HTTP 429 rate limit")).kind, "transient");
  assert.equal(classify(new Error("something unusual")).kind, "transient");
});

test("transient failures retry with backoff; consent failures do not", async () => {
  const delays = [];
  const sleep = async (ms) => {
    delays.push(ms);
  };
  let calls = 0;
  const recovered = await attempt(
    () => {
      calls += 1;
      if (calls < 3) throw new Error("fetch failed: network unreachable");
      return "ok";
    },
    { sleep },
  );
  assert.equal(recovered, "ok");
  assert.equal(calls, 3);
  assert.deepEqual(delays, [1000, 3000]);
  const refused = attempt(
    () => {
      throw new Error("invalid_grant: revoked");
    },
    { sleep },
  );
  await assert.rejects(refused, /invalid_grant/);
  assert.deepEqual(delays, [1000, 3000]);
});

test("refreshes each marketplace before expiry, logs the reason, marks it ok", async () => {
  const calls = [];
  const db = fakeDb();
  const out = await refresh(db, "owner-1", {
    now: NOW,
    sleep: instant,
    platforms: ["ebay"],
    connectors: { ebay: connector(() => "fresh-token") },
  });
  assert.deepEqual(
    out.fixed.map((f) => f.platform),
    ["ebay"],
  );
  assert.match(out.fixed[0].reason, /scheduled refresh before expiry/);
  assert.deepEqual(db.state.log, [
    { tenant_id: "owner-1", platform: "ebay", outcome: "refreshed", reason: out.fixed[0].reason },
  ]);
  assert.deepEqual(
    db.state.status.map((r) => [r.id, r.status]),
    [["ebay", "ok"]],
  );
  assert.equal(JSON.stringify(out).includes("fresh-token"), false);
  void calls;
});

test("one refresh per platform per hour — the next run skips while still fresh", async () => {
  let calls = 0;
  const logRows = [
    {
      tenant_id: "owner-1",
      platform: "ebay",
      outcome: "refreshed",
      created_at: new Date(NOW - 10 * 60000).toISOString(),
    },
  ];
  const db = fakeDb({ logRows });
  const out = await refresh(db, "owner-1", {
    now: NOW,
    sleep: instant,
    platforms: ["ebay"],
    connectors: {
      ebay: connector(() => {
        calls += 1;
        return "token";
      }),
    },
  });
  assert.equal(calls, 0);
  assert.match(out.skipped[0].reason, /still fresh — eBay tokens were refreshed 10 min ago/);
  assert.deepEqual(db.state.log, logRows);
});

test("transient failures are retried, logged, and never alert", async () => {
  let calls = 0;
  const db = fakeDb();
  const out = await refresh(db, "owner-1", {
    now: NOW,
    sleep: instant,
    platforms: ["ebay"],
    connectors: {
      ebay: connector(() => {
        calls += 1;
        throw Object.assign(new Error("eBay did not respond within 10s while refreshing the access token"), {
          statusCode: 502,
        });
      }),
    },
  });
  assert.equal(calls, 3);
  assert.deepEqual(
    out.transient.map((t) => t.platform),
    ["ebay"],
  );
  assert.deepEqual(out.consent, []);
  assert.deepEqual(
    db.state.log.map((r) => r.outcome),
    ["transient_failure"],
  );
  assert.match(db.state.log[0].reason, /Buddy will try again next run and never alerts for this/);
  assert.deepEqual(db.state.status, []);
});

test("a revoked authorization marks the platform broken once, with one reconnect link", async () => {
  const db = fakeDb();
  const out = await refresh(db, "owner-1", {
    now: NOW,
    sleep: instant,
    platforms: ["ebay"],
    connectors: {
      ebay: connector(
        () => new Error("eBay token refresh returned HTTP 400 (invalid_grant: refresh token was revoked)"),
      ),
    },
  });
  assert.deepEqual(
    out.consent.map((c) => [c.platform, c.reconnectUrl]),
    [["ebay", "/key-station?site=ebay&mode=reconnect"]],
  );
  assert.deepEqual(
    db.state.log.map((r) => r.outcome),
    ["needs_consent"],
  );
  assert.deepEqual(
    db.state.status.map((r) => [r.id, r.status]),
    [["ebay", "broken"]],
  );
  const again = await refresh(fakeDb(), "owner-1", {
    now: NOW + REFRESH,
    sleep: instant,
    platforms: ["ebay"],
    connectors: {
      ebay: connector(
        () => new Error("eBay token refresh returned HTTP 400 (invalid_grant: refresh token was revoked)"),
      ),
    },
  });
  assert.equal(again.consent.length, 1);
});

const REFRESH = 61 * 60000;

test("Shopify is checked honestly: nothing expires, nothing is claimed", async () => {
  const db = fakeDb();
  const out = await refresh(db, "owner-1", {
    now: NOW,
    sleep: instant,
    platforms: ["shopify"],
    connectors: { shopify: connector(() => "shop-token") },
  });
  assert.equal(out.fixed.length, 1);
  assert.match(out.fixed[0].reason, /do not expire until the app is uninstalled/);
});

test("social tokens refresh through the encrypted store and never reach the report", async () => {
  const stored = [];
  const db = fakeDb();
  const creds = {
    accessToken: "old-token",
    refreshToken: "rt",
    expiresAt: NOW + 2 * 3600000,
    scopes: ["s"],
    accountIdentifier: "chan-1",
  };
  const out = await refresh(db, "owner-1", {
    now: NOW,
    sleep: instant,
    platforms: [],
    userId: "user-1",
    social: socialDeps({ creds, stored }),
    socialRefresh: async () => ({
      ok: true,
      token: {
        accessToken: "new-token",
        refreshToken: "rt2",
        expiresIn: 3600,
        expiresAt: NOW + 3600000,
        scopes: ["s"],
      },
    }),
    env: ENV,
  });
  assert.deepEqual(
    out.fixed.map((f) => f.platform),
    ["social-youtube"],
  );
  assert.match(out.fixed[0].reason, /expires in \d+ min — refreshed now, saved encrypted server-side/);
  assert.equal(stored.length, 1);
  assert.equal(stored[0].merged.accountIdentifier, "chan-1");
  assert.deepEqual(stored[0].merged.scopes, ["s"]);
  assert.deepEqual(
    db.state.status.map((r) => [r.id, r.status]),
    [["social-youtube", "ok"]],
  );
  const text = JSON.stringify(out);
  assert.equal(text.includes("new-token"), false);
  assert.equal(text.includes("old-token"), false);
});

test("social platforms stay untouched while their token has over a day left", async () => {
  let refreshed = 0;
  const db = fakeDb();
  const out = await refresh(db, "owner-1", {
    now: NOW,
    sleep: instant,
    platforms: [],
    userId: "user-1",
    social: socialDeps({ creds: { accessToken: "a", refreshToken: "r", expiresAt: NOW + 10 * 86400000 } }),
    socialRefresh: async () => {
      refreshed += 1;
      return { ok: true, token: { accessToken: "b", expiresIn: 3600 } };
    },
    env: ENV,
  });
  assert.equal(refreshed, 0);
  const fresh = out.skipped.find((entry) => /over a day of token left/.test(entry.reason));
  assert.ok(fresh, "a token with plenty of time left is left alone");
  assert.deepEqual(db.state.status, []);
});

test("social refresh without a refresh token is an honest skip, not an alert", async () => {
  const db = fakeDb();
  const out = await refresh(db, "owner-1", {
    now: NOW,
    sleep: instant,
    platforms: [],
    userId: "user-1",
    social: socialDeps({ creds: { accessToken: "a", refreshToken: null, expiresAt: NOW - 1000 } }),
    socialRefresh: async () => {
      throw new Error("must not be called");
    },
    env: ENV,
  });
  assert.deepEqual(out.consent, []);
  const noToken = out.skipped.find((entry) => /no refresh token saved for YouTube/.test(entry.reason));
  assert.ok(noToken, "a login without a refresh token is an honest skip");
});

test("a refused social refresh points at the social reconnect screen", async () => {
  const db = fakeDb();
  const out = await refresh(db, "owner-1", {
    now: NOW,
    sleep: instant,
    platforms: [],
    userId: "user-1",
    social: socialDeps({ creds: { accessToken: "a", refreshToken: "r", expiresAt: NOW - 1000 } }),
    socialRefresh: async () => ({ ok: false, kind: "consent", reason: "invalid_grant: user revoked access" }),
    env: ENV,
  });
  assert.deepEqual(
    out.consent.map((c) => [c.platform, c.reconnectUrl]),
    [["social-youtube", "/social?connect=youtube"]],
  );
  assert.deepEqual(
    db.state.status.map((r) => [r.id, r.status]),
    [["social-youtube", "broken"]],
  );
});

test("morning run's line reads like words and says nothing was needed", () => {
  const fixed = morningLine({
    fixed: [{ platform: "ebay", label: "eBay", reason: "scheduled refresh before expiry" }],
    consent: [],
    transient: [],
    skipped: [],
  });
  assert.match(fixed, /Auto-reconnect fixed 1 connection: eBay \(scheduled refresh before expiry\)/);
  const mixed = morningLine({
    fixed: [],
    consent: [{ platform: "ebay", label: "eBay", reason: "revoked" }],
    transient: [{ platform: "etsy", label: "Etsy", reason: "timeout" }],
    skipped: [],
  });
  assert.match(mixed, /1 connection needs your yes: eBay — revoked/);
  assert.match(mixed, /1 platform could not be reached \(Etsy\)/);
  assert.equal(morningLine({ fixed: [], consent: [], transient: [], skipped: [] }), "");
});

test("shelfline config carries one-key setup and never a secret", () => {
  const env = {
    ...ENV,
    READ_FEED_KEY: "r".repeat(40),
    EDIT_FEED_KEY: "e".repeat(40),
    SHIPPO_API_TOKEN: "shippo-secret",
    FB_ACCESS_TOKEN: "fb-secret",
  };
  const config = shelflineConfig(env);
  assert.equal(config.appUrl, "https://boss.example.com");
  assert.equal(config.buddyLiveUrl, "https://boss.example.com/buddy-live");
  assert.equal(config.auth.readHeader, "X-Read-Key");
  assert.ok(config.endpoints.decisions.includes("/api/empire/shipping/approve"));
  assert.ok(config.endpoints.decisions.includes("/api/empire/messages/discard"));
  assert.match(config.auth.decisionNote, /503/);
  const text = JSON.stringify(config);
  for (const secret of ["r".repeat(40), "e".repeat(40), "shippo-secret", "fb-secret"])
    assert.equal(text.includes(secret), false, `leaked ${secret.slice(0, 6)}`);
  for (const key of Object.keys(config)) assert.equal(/secret|token|password/i.test(key), false);
});

test("the schedules and the feed actually wire auto-reconnect and the config", () => {
  const cron = require("node:fs").readFileSync(
    require("node:path").join(__dirname, "../pages/api/cron/morning-run.ts"),
    "utf8",
  );
  assert.match(cron, /lib\/buddy\/autoReconnect/);
  assert.match(cron, /morningLine\(await refresh\(db, tenantId/);
  const health = require("node:fs").readFileSync(
    require("node:path").join(__dirname, "../pages/api/buddy/connection-health.js"),
    "utf8",
  );
  assert.match(health, /autoReconnect = await refresh\(db, session\.tenantId, \{ userId: session\.userId/);
  const overview = require("node:fs").readFileSync(
    require("node:path").join(__dirname, "../pages/api/empire/overview.js"),
    "utf8",
  );
  assert.match(overview, /shelfline: shelflineConfig\(process\.env\)/);
});

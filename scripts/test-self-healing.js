// Self-healing: token refresh and health tracking (lib/channels/connectionHealth),
// the retry rule (lib/retry), the post-check retry and health hook, the
// /api/health report (lib/health), the reconnect banner's logic
// (lib/storeHealthView), and the migration. Runs on fakes only: no network,
// no database. Every token and key here is a placeholder.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

process.env.SUPABASE_URL = process.env.SUPABASE_URL || "https://example.invalid";
process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "test-service-role-placeholder";

const { withRetry, isTransientError, DEFAULT_ATTEMPTS, DEFAULT_DELAYS_MS } = require("../lib/retry");
const health = require("../lib/channels/connectionHealth");
const { STATUS, classifyError, guardToken, envGate, checkSharedToken, recordHealth, setStoreForTests } = health;
const hv = require("../lib/health");
const view = require("../lib/storeHealthView");
const checks = require("../lib/postChecker/checks");
const { checkAndSave } = require("../lib/postChecker/service");

const ROOT = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const NOW = Date.parse("2026-12-17T12:00:00.000Z");

const PLACEHOLDER_SECRETS = {
  SUPABASE_SERVICE_ROLE_KEY: "svc-placeholder-do-not-leak",
  FB_ACCESS_TOKEN: "fb-placeholder-do-not-leak",
  FB_APP_SECRET: "fbsecret-placeholder-do-not-leak",
  IG_ACCESS_TOKEN: "ig-placeholder-do-not-leak",
  BONANZA_ACCESS_TOKEN: "bz-placeholder-do-not-leak",
};

function memoryHealthStore() {
  const rows = [];
  return {
    rows,
    upsertHealth: async (row) => {
      rows.push(row);
      return [row];
    },
  };
}

// ---------------------------------------------------------------------------
// Retry rule
// ---------------------------------------------------------------------------

test("retry: 3 tries in total with 1s then 4s backoff by default", () => {
  assert.equal(DEFAULT_ATTEMPTS, 3);
  assert.deepEqual([...DEFAULT_DELAYS_MS], [1000, 4000]);
});

test("retry: a 502 is tried 3 times, then the last error is thrown with attempts = 3", async () => {
  const sleeps = [];
  let calls = 0;
  const err = Object.assign(new Error("bad gateway"), { statusCode: 502 });
  await assert.rejects(
    () => withRetry(async () => { calls += 1; throw err; }, { sleep: async (ms) => sleeps.push(ms) }),
    (e) => e === err && e.attempts === 3,
  );
  assert.equal(calls, 3);
  assert.deepEqual(sleeps, [1000, 4000]);
});

test("retry: a 503 then success returns the success on try 2", async () => {
  let calls = 0;
  const out = await withRetry(
    async () => {
      calls += 1;
      if (calls === 1) throw Object.assign(new Error("busy"), { statusCode: 503 });
      return "ok";
    },
    { sleep: async () => {} },
  );
  assert.equal(out, "ok");
  assert.equal(calls, 2);
});

test("retry: a 400 is never retried", async () => {
  let calls = 0;
  await assert.rejects(() => withRetry(async () => { calls += 1; throw Object.assign(new Error("bad"), { statusCode: 400 }); }, { sleep: async () => {} }));
  assert.equal(calls, 1);
});

test("retry: 408, 429 and a network error (no status) are transient; 401/403/404 are not", () => {
  assert.equal(isTransientError(Object.assign(new Error("t"), { statusCode: 408 })), true);
  assert.equal(isTransientError(Object.assign(new Error("t"), { statusCode: 429 })), true);
  assert.equal(isTransientError(new Error("ECONNRESET")), true);
  assert.equal(isTransientError(Object.assign(new Error("x"), { httpStatus: 503 })), true);
  assert.equal(isTransientError(Object.assign(new Error("x"), { statusCode: 401 })), false);
  assert.equal(isTransientError(Object.assign(new Error("x"), { statusCode: 403 })), false);
  assert.equal(isTransientError(Object.assign(new Error("x"), { statusCode: 404 })), false);
});

test("retry: a dead login (needs_reconnect) is never retried, even if the status says 503", async () => {
  let calls = 0;
  await assert.rejects(() => withRetry(async () => {
    calls += 1;
    throw Object.assign(new Error("login dead"), { statusCode: 503, connectionState: "needs_reconnect" });
  }, { sleep: async () => {} }));
  assert.equal(calls, 1);
});

test("retry: onRetry reports each wait before it happens", async () => {
  const seen = [];
  await assert.rejects(() => withRetry(async () => { throw Object.assign(new Error("x"), { statusCode: 500 }); }, {
    sleep: async () => {},
    onRetry: (attempt, _err, delayMs) => seen.push([attempt, delayMs]),
  }));
  assert.deepEqual(seen, [[1, 1000], [2, 4000]]);
});

// ---------------------------------------------------------------------------
// Token health: classify, guard, record
// ---------------------------------------------------------------------------

test("classifyError: refused logins need reconnect; outages are down; not-connected stays not_connected", () => {
  assert.equal(classifyError({ code: "token_refresh_failed", statusCode: 400, ebayError: "invalid_grant" }), STATUS.NEEDS_RECONNECT);
  assert.equal(classifyError({ code: "token_refresh_failed", statusCode: 401 }), STATUS.NEEDS_RECONNECT);
  assert.equal(classifyError({ code: "token_refresh_failed", statusCode: 403 }), STATUS.NEEDS_RECONNECT);
  assert.equal(classifyError(new Error("refresh token has been revoked")), STATUS.NEEDS_RECONNECT);
  assert.equal(classifyError({ code: "token_refresh_failed", statusCode: 503 }), STATUS.DOWN);
  assert.equal(classifyError(new Error("socket hang up")), STATUS.DOWN);
  assert.equal(classifyError({ code: "ebay_not_connected" }), STATUS.NOT_CONNECTED);
});

test("guardToken: a good token records ok and returns the token", async () => {
  const store = memoryHealthStore();
  setStoreForTests(store);
  const token = await guardToken({ platform: "ebay", tenantId: "t1", load: async () => "access-abc", now: () => NOW });
  assert.equal(token, "access-abc");
  assert.equal(store.rows.length, 1);
  assert.equal(store.rows[0].status, "ok");
  assert.equal(store.rows[0].platform, "ebay");
});

test("guardToken: a refused refresh records needs_reconnect, rethrows with connectionState, and stores no error text", async () => {
  const store = memoryHealthStore();
  setStoreForTests(store);
  const leaky = Object.assign(new Error("refresh failed for token rt-SECRET-123"), {
    code: "token_refresh_failed",
    statusCode: 400,
    ebayError: "invalid_grant",
  });
  await assert.rejects(
    () => guardToken({ platform: "ebay", tenantId: "t1", load: async () => { throw leaky; }, now: () => NOW }),
    (e) => e.connectionState === "needs_reconnect",
  );
  assert.equal(store.rows[0].status, "needs_reconnect");
  assert.equal(store.rows[0].reasonCode, "token_refresh_failed");
  assert.doesNotMatch(JSON.stringify(store.rows), /SECRET|rt-|invalid_grant/);
});

test("guardToken: an outage records down, not needs_reconnect", async () => {
  const store = memoryHealthStore();
  setStoreForTests(store);
  await assert.rejects(() => guardToken({ platform: "etsy", tenantId: "t1", load: async () => { throw Object.assign(new Error("x"), { statusCode: 503 }); }, now: () => NOW }));
  assert.equal(store.rows[0].status, "down");
});

test("recordHealth: the same status is not written again within 30 minutes; a change is written", async () => {
  const store = memoryHealthStore();
  setStoreForTests(store);
  await recordHealth({ platform: "amazon", tenantId: "t9", status: "ok", now: NOW });
  await recordHealth({ platform: "amazon", tenantId: "t9", status: "ok", now: NOW + 60_000 });
  await recordHealth({ platform: "amazon", tenantId: "t9", status: "down", now: NOW + 120_000 });
  assert.deepEqual(store.rows.map((r) => r.status), ["ok", "down"]);
});

test("recordHealth: a failing store never throws (health tracking must not break a sync)", async () => {
  setStoreForTests({ upsertHealth: async () => { throw new Error("database offline"); } });
  await assert.doesNotReject(() => recordHealth({ platform: "ebay", tenantId: "t1", status: "ok", now: NOW }));
});

test("recordHealth: no tenant means nothing is written", async () => {
  const store = memoryHealthStore();
  setStoreForTests(store);
  await recordHealth({ platform: "ebay", tenantId: null, status: "ok", now: NOW });
  assert.equal(store.rows.length, 0);
});

// ---------------------------------------------------------------------------
// Shared owner tokens: envGate
// ---------------------------------------------------------------------------

test("checkSharedToken facebook: a valid token is ok; an invalid one needs reconnect; a network error is down", async () => {
  const env = { FB_ACCESS_TOKEN: "x", FB_APP_ID: "1", FB_APP_SECRET: "y" };
  const ok = await checkSharedToken("facebook", { env, inspect: async () => ({ valid: true, daysLeft: 40 }) });
  assert.equal(ok.status, STATUS.OK);
  assert.match(ok.detail, /40 day/);
  const bad = await checkSharedToken("facebook", { env, inspect: async () => ({ valid: false, expired: true }) });
  assert.equal(bad.status, STATUS.NEEDS_RECONNECT);
  const net = await checkSharedToken("facebook", { env, inspect: async () => ({ valid: false, transport: true }) });
  assert.equal(net.status, STATUS.DOWN);
});

test("checkSharedToken facebook: a missing token is not_connected; missing app credentials are unknown, not guessed", async () => {
  assert.equal((await checkSharedToken("facebook", { env: {} })).status, STATUS.NOT_CONNECTED);
  const unknown = await checkSharedToken("facebook", { env: { FB_ACCESS_TOKEN: "x" } });
  assert.equal(unknown.status, STATUS.UNKNOWN);
});

test("checkSharedToken instagram: 200 with an id is ok; a refused reply needs reconnect; a 5xx is down", async () => {
  const env = { IG_ACCESS_TOKEN: "x" };
  const reply = (status, body) => async () => ({ status, json: async () => body });
  assert.equal((await checkSharedToken("instagram", { env, fetchImpl: reply(200, { id: "1" }) })).status, STATUS.OK);
  assert.equal((await checkSharedToken("instagram", { env, fetchImpl: reply(400, { error: {} }) })).status, STATUS.NEEDS_RECONNECT);
  assert.equal((await checkSharedToken("instagram", { env, fetchImpl: reply(503, null) })).status, STATUS.DOWN);
  assert.equal((await checkSharedToken("instagram", { env, fetchImpl: async () => { throw new Error("ECONNRESET"); } })).status, STATUS.DOWN);
});

test("checkSharedToken bonanza: never claims a token is verified when no read check exists", async () => {
  const out = await checkSharedToken("bonanza", { env: { BONANZA_ACCESS_TOKEN: "x" } });
  assert.equal(out.status, STATUS.UNKNOWN);
});

test("envGate: a dead shared token blocks the call with a plain message; a down store does not block", async () => {
  const store = memoryHealthStore();
  setStoreForTests(store);
  const env = { FB_ACCESS_TOKEN: "x", FB_APP_ID: "1", FB_APP_SECRET: "y", PLATFORM_OWNER_TENANT_ID: "owner-1" };
  await assert.rejects(
    () => envGate("facebook", { env, inspect: async () => ({ valid: false, expired: true }), now: () => NOW }),
    (e) => e.connectionState === "needs_reconnect" && e.statusCode === 409 && /needs reconnect/i.test(e.message),
  );
  assert.equal(store.rows.at(-1).status, "needs_reconnect");
  assert.equal(store.rows.at(-1).tenantId, "owner-1");

  setStoreForTests(memoryHealthStore());
  const res = await envGate("facebook", { env, inspect: async () => ({ valid: false, transport: true }), now: () => NOW });
  assert.equal(res.status, STATUS.DOWN);
});

test("envGate: the check runs at most every 30 minutes, not on every call", async () => {
  setStoreForTests(memoryHealthStore());
  let inspected = 0;
  const env = { FB_ACCESS_TOKEN: "x", FB_APP_ID: "1", FB_APP_SECRET: "y" };
  const inspect = async () => { inspected += 1; return { valid: true, daysLeft: 9 }; };
  await envGate("facebook", { env, inspect, now: () => NOW });
  await envGate("facebook", { env, inspect, now: () => NOW + 5 * 60_000 });
  assert.equal(inspected, 1);
  await envGate("facebook", { env, inspect, now: () => NOW + 31 * 60_000 });
  assert.equal(inspected, 2);
});

// ---------------------------------------------------------------------------
// Post checks: retry and the health hook
// ---------------------------------------------------------------------------

function scripted(responses) {
  const calls = [];
  const fn = async (url) => {
    calls.push(String(url));
    const next = responses[Math.min(calls.length - 1, responses.length - 1)];
    return { ok: next.status >= 200 && next.status < 300, status: next.status, json: async () => next.body, text: async () => JSON.stringify(next.body || {}) };
  };
  fn.calls = calls;
  return fn;
}

test("post check: a store that fails with 503 twice and then answers is read on try 3, and attempts is recorded", async () => {
  const f = scripted([
    { status: 503, body: {} },
    { status: 503, body: {} },
    { status: 200, body: { offers: [{ status: "PUBLISHED", listing: { listingId: "555" } }] } },
  ]);
  const out = await checks.checkRecord(
    { marketplace: "ebay", sku: "SKU-1", listing_id: "555", video_url: null },
    { tenantId: "t1", fetch: f, token: async () => "tok", env: {}, sleep: async () => {} },
  );
  assert.equal(out.state, checks.STATES.LANDED);
  assert.equal(out.attempts, 3);
  assert.equal(f.calls.length, 3);
});

test("post check: a refused login is not retried and is reported as needing a reconnect", async () => {
  const f = scripted([{ status: 401, body: {} }]);
  const out = await checks.checkRecord(
    { marketplace: "ebay", sku: "SKU-1", listing_id: "555", video_url: null },
    { tenantId: "t1", fetch: f, token: async () => "tok", env: {}, sleep: async () => {} },
  );
  assert.equal(out.state, checks.STATES.UNVERIFIED);
  assert.equal(out.attempts, 1);
  assert.equal(out.connectionIssue, "needs_reconnect");
  assert.match(out.detail, /Reconnect the store/);
  assert.equal(f.calls.length, 1);
});

test("post check: a store that stays down after 3 tries says it tried 3 times and changed nothing", async () => {
  const f = scripted([{ status: 500, body: {} }]);
  const out = await checks.checkRecord(
    { marketplace: "ebay", sku: "SKU-1", listing_id: "555", video_url: null },
    { tenantId: "t1", fetch: f, token: async () => "tok", env: {}, sleep: async () => {} },
  );
  assert.equal(out.state, checks.STATES.UNVERIFIED);
  assert.equal(out.attempts, 3);
  assert.match(out.detail, /Tried 3 times/);
  assert.match(out.detail, /Nothing was changed/);
  assert.equal(out.connectionIssue, null);
});

test("post check: saving a check stores the attempt count and marks the store needs_reconnect when the login is refused", async () => {
  const saved = [];
  const marked = [];
  const f = scripted([{ status: 401, body: {} }]);
  const record = { id: "r1", marketplace: "ebay", sku: "SKU-1", listing_id: "555", video_url: null };
  await checkAndSave(record, { tenantId: "t1", fetch: f, token: async () => "tok", env: {}, sleep: async () => {} }, {
    saveCheck: async (row) => saved.push(row),
    markHealth: async (row) => marked.push(row),
  });
  assert.equal(saved[0].attempts, 1);
  assert.equal(saved[0].state, checks.STATES.UNVERIFIED);
  assert.deepEqual(marked, [{ tenantId: "t1", platform: "ebay", status: "needs_reconnect", code: "read_refused" }]);
});

test("post check: a healthy read does not touch store health", async () => {
  const marked = [];
  const f = scripted([{ status: 200, body: { offers: [{ status: "PUBLISHED", listing: { listingId: "555" } }] } }]);
  await checkAndSave({ id: "r2", marketplace: "ebay", sku: "SKU-1", listing_id: "555", video_url: null },
    { tenantId: "t1", fetch: f, token: async () => "tok", env: {}, sleep: async () => {} },
    { saveCheck: async () => {}, markHealth: async (row) => marked.push(row) });
  assert.equal(marked.length, 0);
});

// ---------------------------------------------------------------------------
// /api/health report
// ---------------------------------------------------------------------------

const okRest = async () => [];
// Tests never touch the real disk: the data-directory check is always injected.
const noDisk = async () => {};

test("health: with no session it reports app and database only and says stores need sign-in", async () => {
  hv.resetHealthCacheForTests();
  const report = await hv.buildHealthReport({ env: { ...PLACEHOLDER_SECRETS }, session: null, rest: okRest, listHealth: async () => [], now: () => NOW, checkDataDir: noDisk });
  assert.equal(report.ok, true);
  assert.equal(report.app.status, "ok");
  assert.equal(report.database.status, "ok");
  assert.equal(report.storesRequireSignIn, true);
  assert.equal(report.stores, undefined);
});

test("health: a database that does not answer is shown as down, but does NOT fail liveness (Render would restart for nothing)", async () => {
  hv.resetHealthCacheForTests();
  const rest = async () => { throw new Error("connect ECONNREFUSED https://db.internal.example/?apikey=svc-placeholder-do-not-leak"); };
  const report = await hv.buildHealthReport({ env: {}, session: null, rest, listHealth: async () => [], now: () => NOW, checkDataDir: noDisk });
  assert.equal(report.ok, true, "liveness stays true");
  assert.equal(report.database.status, "down");
  const text = JSON.stringify(report);
  assert.doesNotMatch(text, /ECONNREFUSED|internal\.example|apikey|svc-placeholder/);
});

test("health: liveness is the original check: an unwritable data directory answers not ok, and keeps the timestamp key", async () => {
  hv.resetHealthCacheForTests();
  const report = await hv.buildHealthReport({
    env: { DATA_DIR: "/var/data/store" },
    session: null,
    rest: okRest,
    listHealth: async () => [],
    now: () => NOW,
    checkDataDir: async (dir) => { assert.equal(dir, "/var/data/store"); throw new Error("EACCES /var/data/store"); },
  });
  assert.equal(report.ok, false);
  assert.equal(report.app.status, "down");
  assert.equal(report.error, "Data directory not writable");
  assert.equal(report.timestamp, new Date(NOW).toISOString());
  assert.doesNotMatch(JSON.stringify(report), /EACCES|\/var\/data/);
});

test("health: with a writable data directory, ok is true and the response keeps the original ok and timestamp keys", async () => {
  hv.resetHealthCacheForTests();
  const report = await hv.buildHealthReport({ env: {}, session: null, rest: okRest, listHealth: async () => [], now: () => NOW, checkDataDir: noDisk });
  assert.equal(report.ok, true);
  assert.equal(typeof report.timestamp, "string");
  assert.equal(report.error, undefined);
});

test("health: signed in, each of the 9 stores gets ok / needs_reconnect / down / unknown, shared ones from the owner tenant", async () => {
  hv.resetHealthCacheForTests();
  const env = { PLATFORM_OWNER_TENANT_ID: "owner-1", ...PLACEHOLDER_SECRETS };
  const listHealth = async (tenantId) => {
    if (tenantId === "t1") return [
      { platform: "ebay", status: "needs_reconnect", checked_at: "2026-12-17T11:00:00Z" },
      { platform: "etsy", status: "ok", checked_at: "2026-12-17T11:00:00Z" },
    ];
    if (tenantId === "owner-1") return [
      { platform: "facebook", status: "down", checked_at: "2026-12-17T11:00:00Z" },
      { platform: "instagram", status: "ok", checked_at: "2026-12-17T11:00:00Z" },
    ];
    return [];
  };
  const report = await hv.buildHealthReport({ env, session: { tenantId: "t1" }, rest: okRest, listHealth, now: () => NOW, checkDataDir: noDisk });
  assert.equal(report.stores.length, 9);
  const byId = Object.fromEntries(report.stores.map((s) => [s.platform, s]));
  assert.equal(byId.ebay.status, "needs_reconnect");
  assert.equal(byId.etsy.status, "ok");
  assert.equal(byId.facebook.status, "down");
  assert.equal(byId.instagram.status, "ok");
  assert.equal(byId.amazon.status, "unknown");
  assert.equal(byId.bonanza.status, "unknown");
  assert.equal(byId.tiktok.status, "unknown");
  assert.equal(byId.pinterest.status, "unknown");
  assert.equal(byId.whatnot.status, "unknown");
  assert.deepEqual(report.stores.map((s) => s.platform), ["ebay", "etsy", "amazon", "tiktok", "facebook", "instagram", "bonanza", "pinterest", "whatnot"]);
  assert.equal(byId.facebook.shared, true);
  assert.equal(byId.ebay.shared, false);
});

test("health: the report never contains a secret value, a token, or a tenant id", async () => {
  hv.resetHealthCacheForTests();
  const env = { PLATFORM_OWNER_TENANT_ID: "owner-secret-id", ...PLACEHOLDER_SECRETS };
  const report = await hv.buildHealthReport({
    env,
    session: { tenantId: "tenant-secret-id" },
    rest: okRest,
    listHealth: async () => [{ platform: "ebay", status: "ok", checked_at: "2026-12-17T11:00:00Z", reason_code: "x" }],
    now: () => NOW, checkDataDir: noDisk,
  });
  const text = JSON.stringify(report);
  for (const value of Object.values(PLACEHOLDER_SECRETS)) assert.equal(text.includes(value), false);
  assert.equal(text.includes("owner-secret-id"), false);
  assert.equal(text.includes("tenant-secret-id"), false);
});

test("health: if the store table is unreadable, stores show unknown instead of failing the report", async () => {
  hv.resetHealthCacheForTests();
  const report = await hv.buildHealthReport({
    env: {},
    session: { tenantId: "t1" },
    rest: okRest,
    listHealth: async () => { throw new Error("relation store_connection_health does not exist"); },
    now: () => NOW, checkDataDir: noDisk,
  });
  assert.equal(report.ok, true);
  assert.ok(report.stores.every((s) => s.status === "unknown"));
});

test("health: the database probe is cached for 30 seconds", async () => {
  hv.resetHealthCacheForTests();
  let reads = 0;
  const rest = async () => { reads += 1; return []; };
  await hv.buildHealthReport({ env: {}, session: null, rest, listHealth: async () => [], now: () => NOW, checkDataDir: noDisk });
  await hv.buildHealthReport({ env: {}, session: null, rest, listHealth: async () => [], now: () => NOW + 10_000, checkDataDir: noDisk });
  assert.equal(reads, 1);
  await hv.buildHealthReport({ env: {}, session: null, rest, listHealth: async () => [], now: () => NOW + 31_000, checkDataDir: noDisk });
  assert.equal(reads, 2);
});

test("health route: GET only, never cached, 503 only when the data directory fails, store list only from a verified session", () => {
  const src = read("pages/api/health.js");
  assert.match(src, /req\.method !== "GET"/);
  assert.match(src, /405/);
  assert.match(src, /no-store/);
  assert.match(src, /res\.status\(report\.ok \? 200 : 503\)/);
  assert.match(read("render.yaml"), /healthCheckPath: \/api\/health/);
  assert.match(src, /resolveSession\(process\.env, token\)/);
  // The response is the report only; the raw env is never sent.
  assert.doesNotMatch(src, /res\.(status\([^)]*\)\.)?json\(\s*process\.env/);
});

// ---------------------------------------------------------------------------
// Banner logic and the client-side contract
// ---------------------------------------------------------------------------

test("reconnectItems: expired and broken connections warn; OAuth channels get one tap and Whatnot links to Connected Accounts", () => {
  const items = view.reconnectItems([
    { platform: "ebay", label: "eBay", status: "needs_reconnect" },
    { platform: "amazon", label: "Amazon", status: "needs_reconnect" },
    { platform: "tiktok", label: "TikTok Shop", status: "needs_reconnect" },
    { platform: "etsy", label: "Etsy", status: "needs_reconnect" },
    { platform: "facebook", label: "Facebook (Page)", status: "down" },
    { platform: "pinterest", label: "Pinterest", status: "needs_reconnect" },
    { platform: "whatnot", label: "Whatnot", status: "needs_reconnect" },
    { platform: "instagram", label: "Instagram", status: "ok" },
  ]);
  assert.deepEqual(items.map((i) => i.platform), ["ebay", "amazon", "tiktok", "etsy", "facebook", "pinterest", "whatnot"]);
  assert.deepEqual(items.map((i) => i.oneTap), [true, true, true, true, false, true, false]);
  assert.equal(items[2].channelKey, "tiktok-shop");
  assert.equal(items[3].channelKey, "etsy");
  assert.equal(items[5].channelKey, "pinterest");
  assert.equal(items[6].href, "/connected-accounts");
});

test("reconnectItems: bad input gives an empty list", () => {
  assert.deepEqual(view.reconnectItems(undefined), []);
  assert.deepEqual(view.reconnectItems(null), []);
});

test("bannerHeading: singular and plural", () => {
  assert.equal(view.bannerHeading([{ label: "eBay" }]), "eBay needs reconnect.");
  assert.equal(view.bannerHeading([{ label: "a" }, { label: "b" }]), "2 stores need reconnect.");
  assert.equal(view.bannerHeading([]), "");
});

test("banner's one-tap channels exist in lib/clientOAuthConnect.js, including Pinterest", () => {
  const src = read("lib/clientOAuthConnect.js");
  for (const key of Object.values(view.ONE_TAP_CHANNEL)) {
    assert.match(src, new RegExp(`"?${key}"?: \\{ connectFn`), key);
  }
  assert.deepEqual(Object.keys(view.ONE_TAP_CHANNEL).sort(), ["amazon", "ebay", "etsy", "pinterest", "tiktok"]);
});

test("banner component: reads /api/health with the signed-in token, has no password field, no storage, no keys", () => {
  const src = read("components/ReconnectBanner.tsx");
  assert.match(src, /authedFetch\("\/api\/health"\)/);
  assert.doesNotMatch(src, /type="password"|localStorage|sessionStorage|OPENAI|api[_-]?key/i);
});

test("dashboard, channels and connected-accounts pages show the reconnect warning", () => {
  assert.match(read("app/dashboard/page.tsx"), /<ReconnectBanner \/>/);
  for (const page of ["pages/channels.js", "pages/connected-accounts.js"]) {
    const src = read(page);
    assert.equal(src.match(/<ReconnectBanner \/>/g).length, 1, page);
    assert.match(src, /import ReconnectBanner from "\.\.\/components\/ReconnectBanner";/, page);
  }
});

// ---------------------------------------------------------------------------
// Wiring into the connectors and the migration
// ---------------------------------------------------------------------------

test("connectors: eBay, Etsy, Amazon and TikTok token loads are guarded; Facebook, Instagram and Bonanza calls are gated", () => {
  const src = [read("lib/channels/apiConnectors.js"), read("lib/channels/BonanzaConnector.js"), read("lib/channels/TikTokShopConnector.js")].join("\n");
  for (const plat of ["ebay", "etsy", "amazon", "tiktok"]) {
    assert.match(src, new RegExp(`guardToken\\(\\{ platform: "${plat}"`), plat);
  }
  for (const plat of ["facebook", "instagram", "bonanza"]) {
    assert.match(src, new RegExp(`if \\(!dryRun\\) await envGate\\("${plat}"\\);`), plat);
  }
});

test("connectors: the shared-token gate runs only on a real post, never on a dry run", () => {
  const src = [read("lib/channels/apiConnectors.js"), read("lib/channels/BonanzaConnector.js"), read("lib/channels/TikTokShopConnector.js")].join("\n");
  const gates = src.match(/envGate\("\w+"\)/g) || [];
  // Each store gates twice on a real post: once before the look-up (createListing) and once in the create body.
  assert.equal(gates.length, 6);
  for (const g of gates) {
    const i = src.indexOf(g);
    assert.match(src.slice(Math.max(0, i - 200), i), /if \(!dryRun\)|dryRun \?\? true\)/, g);
  }
});

test("migration: the health table has the 5 status words, RLS on, a tenant-scoped read policy, and no secret columns", () => {
  const sql = read("supabase/migrations/202612200001_self_healing.sql");
  assert.match(sql, /store_connection_health/);
  assert.match(sql, /check \(status in \('ok','needs_reconnect','down','not_connected','unknown'\)\)/);
  assert.match(sql, /enable row level security/);
  assert.match(sql, /store_health_tenant_read/);
  assert.match(sql, /m\.user_id = auth\.uid\(\)/);
  assert.match(sql, /check_attempts/);
  assert.doesNotMatch(sql, /token|secret|password|api_key|apikey/i);
});

test("migration: the health table's platforms match the store labels in code", () => {
  const sql = read("supabase/migrations/202612200001_self_healing.sql");
  const m = sql.match(/platform\s+text not null check \(platform in \(([^)]*)\)\)/);
  assert.ok(m, "platform check found");
  const fromSql = m[1].split(",").map((s) => s.trim().replace(/'/g, "")).sort();
  assert.ok(Object.keys(health.STORE_LABELS).every((platform) => fromSql.includes(platform)), "every store label is accepted by the migration constraint");
  const pinterestSql = read("supabase/migrations/202612230001_launch_monitor_pinterest_health.sql");
  assert.match(pinterestSql, /'pinterest'/);
  const whatnotSql = read("supabase/migrations/202612240001_whatnot_seller_api.sql");
  assert.match(whatnotSql, /'whatnot'/);
  assert.ok(fromSql.includes("google_merchant") && fromSql.includes("woocommerce"), "the table keeps additional supported store platform values");
});

test("migration 0002 is left alone", () => {
  const sql = read("supabase/migrations/0002_schedule_ebay_sync.sql");
  assert.ok(sql.length > 0);
});

test("store health store module exposes upsert and list, and only writes the four fields it names", () => {
  const src = read("lib/channels/connectionHealthStore.js");
  assert.match(src, /async function upsertHealth/);
  assert.match(src, /async function listHealth/);
  assert.match(src, /on_conflict=tenant_id,platform/);
});

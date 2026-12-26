"use strict";
// Key Keeper Step 2 — scheduled read-only checks for every posting account.
// Fake HTTP only: no real network, no real secrets, nothing is ever posted.
// Every request is answered in memory and any unexpected URL throws, so a
// publish call would fail this suite immediately.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");

const {
  POSTING_ACCOUNTS,
  PROBES,
  PLAIN_REASONS,
  UNUSED_MARKETPLACES,
  plainVerdict,
  runPostingAccountChecks,
  readStoredAccountChecks,
} = require("../lib/socialAccountProbes");
const { STATUS } = require("../lib/channels/connectionHealth");
const { runScheduledSocialChecks } = require("../lib/socialConnectionMonitor");
const { loadTsModule } = require("./helpers/load-ts");

const NOW = Date.parse("2026-12-27T09:00:00.000Z");
const TOKEN = (name) => `fake-${name}-token`; // fake values only — never a real credential

const ENV = {
  SUPABASE_URL: "https://db.test",
  SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
  SECRET_KEY: "fake-encryption-key",
  PLATFORM_OWNER_TENANT_ID: "tenant-test",
  FB_ACCESS_TOKEN: TOKEN("facebook-page"),
  FB_PAGE_ID: "page-123",
  IG_ACCESS_TOKEN: TOKEN("instagram"),
  PINTEREST_API_ENV: "standard",
};

const ACCOUNT_IDS = ["facebook-page", "instagram", "threads", "linkedin", "pinterest", "tiktok", "x", "youtube", "bluesky"];
const STORE_LOGINS = {
  threads: { accessToken: TOKEN("threads") },
  linkedin: { accessToken: TOKEN("linkedin") },
  tiktok: { accessToken: TOKEN("tiktok") },
  twitter: { accessToken: TOKEN("x") },
  youtube: { accessToken: TOKEN("youtube") },
};

const json = (data, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => data, text: async () => JSON.stringify(data) });

/** Answers each account's identity GET; anything else throws. */
function fakeHttp({ answers = {}, requests = [] } = {}) {
  const bodies = {
    "graph.facebook.com": { id: "page-123", name: "Fake Page" },
    "graph.instagram.com": { username: "fake_ig", id: "ig-1" },
    "graph.threads.net": { username: "fake_threads", id: "th-1" },
    "api.linkedin.com": { sub: "li-1", name: "Fake Shop" },
    "api.pinterest.com": { username: "fakepins" },
    "open.tiktokapis.com": { data: { user: { open_id: "tt-1", display_name: "Fake TikTok" } } },
    "api.twitter.com": { data: { id: "x-1", username: "fakex" } },
    "googleapis.com": { items: [{ id: "ch-1", snippet: { title: "Fake Channel" } }] },
    "bsky.social": { handle: "fake.bsky.social", did: "did:fake" },
  };
  const handler = async (url, options = {}) => {
    const target = String(url);
    const method = String(options.method || "GET").toUpperCase();
    requests.push({ url: target, method, headers: options.headers || {} });
    if (method !== "GET") throw new Error(`a read-only check must never use ${method}: ${target}`);
    for (const key of Object.keys(bodies)) {
      if (!target.includes(key)) continue;
      const answer = answers[key] || {};
      return json(answer.body || bodies[key], answer.status || 200);
    }
    throw new Error(`unexpected request in test (nothing is allowed to post): ${method} ${target}`);
  };
  return { handler, requests };
}

function healthStore(previousRows = []) {
  const saved = [];
  return {
    saved,
    readHealth: async () => previousRows,
    saveHealth: async (row) => {
      saved.push({ ...row });
      return row;
    },
  };
}

async function runChecks(overrides = {}) {
  const http = overrides.http || fakeHttp();
  const store = overrides.store || healthStore();
  const report = await runPostingAccountChecks({
    env: overrides.env || ENV,
    now: NOW,
    fetchImpl: http.handler,
    tenantId: "tenant-test",
    userId: "user-test",
    getStored: overrides.getStored || (async (_env, _userId, platform) => STORE_LOGINS[platform] || null),
    resolvePinterest: overrides.resolvePinterest || (async () => ({ accessToken: TOKEN("pinterest"), boardId: "board-1", source: "store" })),
    findUserId: async () => "user-test",
    readHealth: store.readHealth,
    saveHealth: store.saveHealth,
    ...(overrides.accounts ? { accounts: overrides.accounts } : {}),
  });
  return { report, http, store };
}

test("every posting account gets exactly one safe read-only GET and is stored with last ok, reason and fix link", async () => {
  const { report, http, store } = await runChecks();

  assert.deepEqual(report.results.map((row) => row.id), ACCOUNT_IDS);
  assert.equal(report.results.find((row) => row.id === "bluesky").status, STATUS.NOT_CONNECTED);

  // One GET per connected account, all identity reads, nothing else.
  assert.equal(http.requests.length, 8);
  for (const request of http.requests) {
    assert.equal(request.method, "GET", "a check never posts");
    assert.match(request.url, /fields=id,name|me\?|userinfo|user_account|boards\?page_size=1|user\/info|users\/me|channels\?part|com\.atproto\.server\.getSession/);
    assert.match(request.headers.Authorization, /^Bearer fake-/, "the saved login is sent, never logged");
  }

  // Stored in the EXISTING connection-health rows, with last ok + plain reason + fix link.
  assert.equal(store.saved.length, 9);
  for (const row of store.saved) {
    assert.ok(row.tenantId === "tenant-test");
    assert.ok(row.checkedAt === new Date(NOW).toISOString());
    assert.ok(row.reasonText && row.reasonText.length > 10, `${row.platform} keeps a plain-words reason`);
    assert.match(row.fixUrl, /^\/(connected-accounts|key-station)/);
    if (row.status === STATUS.OK) assert.equal(row.lastOkAt, new Date(NOW).toISOString());
  }
  const facebook = store.saved.find((row) => row.platform === "facebook");
  assert.equal(facebook.status, STATUS.OK);
  assert.match(facebook.reasonText, /Facebook Page answered its read-only account check/);
  assert.equal(facebook.lastOkAt, new Date(NOW).toISOString());
  assert.equal(facebook.fixUrl, "/connected-accounts?connect=facebook");

  // No token ever reaches a result, a stored row or the response.
  assert.equal(JSON.stringify(report).includes("fake-"), false);
  assert.equal(JSON.stringify(store.saved).includes("fake-"), false);
  assert.equal(report.working, 8);
  assert.equal(report.needsYou, 0);
  assert.match(report.note, /nothing was posted/);
});

test("plain words for expired, needs sign-in again, app in Testing mode, and missing board", async () => {
  const expired = await runChecks({ http: fakeHttp({ answers: { "api.twitter.com": { status: 401, body: { title: "Unauthorized" } } } }) });
  const x = expired.report.results.find((row) => row.id === "x");
  assert.equal(x.status, STATUS.NEEDS_RECONNECT);
  assert.equal(x.reasonCode, "expired");
  assert.match(x.reason, /X \(Twitter\) login expired or was revoked\. Reconnect X \(Twitter\) once/);

  const signIn = await runChecks({ http: fakeHttp({ answers: { "graph.threads.net": { status: 403, body: { error: "forbidden" } } } }) });
  const threads = signIn.report.results.find((row) => row.id === "threads");
  assert.equal(threads.reasonCode, "needs_sign_in_again");
  assert.match(threads.reason, /Threads needs you to sign in again and approve the permissions/);

  const testingMode = await runChecks({
    http: fakeHttp({ answers: { "googleapis.com": { status: 400, body: { error: "invalid_grant", error_description: "Token has been expired or revoked." } } } }),
  });
  const youtube = testingMode.report.results.find((row) => row.id === "youtube");
  assert.equal(youtube.reasonCode, "app_in_testing_mode");
  assert.match(youtube.reason, /Google app is probably still in Testing mode/);
  assert.match(youtube.reason, /7 days/);

  const noBoard = await runChecks({ resolvePinterest: async () => ({ accessToken: TOKEN("pinterest"), boardId: null, source: "store" }) });
  const pinterest = noBoard.report.results.find((row) => row.id === "pinterest");
  assert.equal(pinterest.reasonCode, "missing_board");
  assert.match(pinterest.reason, /Pinterest is connected, but no board is picked yet/);
  assert.equal(pinterest.fixUrl, "/key-station?site=pinterest&mode=reconnect");
  assert.equal(pinterest.lastOkAt, new Date(NOW).toISOString(), "the login itself worked; only the board is missing");

  const unreachable = await runChecks({ http: fakeHttp({ answers: { "api.linkedin.com": { status: 503, body: {} } } }) });
  const linkedin = unreachable.report.results.find((row) => row.id === "linkedin");
  assert.equal(linkedin.status, STATUS.DOWN);
  assert.match(linkedin.reason, /could not be reached just now\. Buddy will try again on the next scheduled check/);
  assert.equal(PLAIN_REASONS.expired("Etsy").includes("Etsy"), true, "reasons are built from the label only");
});

test("last ok time survives a later failure, so Josh always sees when it last really worked", async () => {
  const lastOk = "2026-12-20T08:00:00.000Z";
  const store = healthStore([{ platform: "social-twitter", status: "ok", last_ok_at: lastOk }]);
  const { report } = await runChecks({ store, http: fakeHttp({ answers: { "api.twitter.com": { status: 401, body: {} } } }) });
  const x = report.results.find((row) => row.id === "x");
  assert.equal(x.status, STATUS.NEEDS_RECONNECT);
  assert.equal(x.lastOkAt, lastOk, "the last good time is kept, never erased by a failure");
  assert.equal(store.saved.find((row) => row.platform === "social-twitter").lastOkAt, lastOk);
});

test("Amazon, Etsy and TikTok Shop are not used: never checked, never stored, never flagged", async () => {
  for (const id of ["amazon", "etsy", "tiktok-shop"]) assert.equal(UNUSED_MARKETPLACES.has(id), true);
  assert.deepEqual(
    POSTING_ACCOUNTS.filter((account) => ["amazon", "etsy", "tiktok-shop"].includes(account.id)),
    [],
    "unused marketplaces are not posting accounts",
  );

  const requests = [];
  const http = fakeHttp({ requests });
  const store = healthStore();
  const etsyAccount = { id: "etsy", label: "Etsy", healthPlatform: "etsy", probe: "instagram", source: "store", oauthPlatform: "etsy", fixUrl: "/connected-accounts?connect=etsy" };
  const report = await runPostingAccountChecks({
    env: ENV,
    now: NOW,
    fetchImpl: http.handler,
    tenantId: "tenant-test",
    userId: "user-test",
    accounts: [etsyAccount, POSTING_ACCOUNTS[0]],
    getStored: async () => ({ accessToken: TOKEN("etsy") }),
    readHealth: store.readHealth,
    saveHealth: store.saveHealth,
  });
  assert.equal(report.results.some((row) => row.id === "etsy"), false);
  assert.equal(requests.length, 1, "only the Facebook Page was checked");
  assert.equal(store.saved.some((row) => row.platform === "etsy"), false);
  assert.equal(report.needsYou, 0);
});

test("Bluesky is only checked when a login is actually saved, and is never flagged broken", async () => {
  const withoutLogin = await runChecks();
  const idle = withoutLogin.report.results.find((row) => row.id === "bluesky");
  assert.equal(idle.status, STATUS.NOT_CONNECTED);
  assert.match(idle.reason, /Bluesky is not connected yet/);
  assert.equal(withoutLogin.http.requests.some((r) => r.url.includes("bsky.social")), false);

  const withLogin = await runChecks({ getStored: async (_env, _userId, platform) => (platform === "bluesky" ? { accessToken: TOKEN("bluesky") } : STORE_LOGINS[platform] || null) });
  const live = withLogin.report.results.find((row) => row.id === "bluesky");
  assert.equal(live.status, STATUS.OK);
  assert.equal(live.identifier, "fake.bsky.social");
  assert.equal(withLogin.http.requests.filter((r) => r.url.includes("bsky.social")).length, 1);
});

test("the existing hourly checker now also runs the posting-account check", async () => {
  const calls = [];
  const posting = { ok: true, checked: 9, working: 8, needsYou: 1, results: [] };
  const result = await runScheduledSocialChecks({
    env: ENV,
    now: NOW,
    restImpl: async (_env, method) => (method === "GET" ? [] : []),
    getCredentials: async () => null,
    refresh: async () => null,
    profileFetchers: {},
    saveHealth: async () => ({}),
    sendAlerts: null,
    runPostingChecks: async (options) => {
      calls.push(options);
      return posting;
    },
  });
  assert.equal(calls.length, 1, "the scheduled pass runs the posting-account check once");
  assert.equal(calls[0].env, ENV);
  assert.equal(calls[0].now, NOW);
  assert.equal(calls[0].tenantId, "tenant-test");
  assert.deepEqual(result.postingAccounts, posting);
});

test("saved results are read back without calling any social site", async () => {
  const stored = await readStoredAccountChecks({
    env: ENV,
    tenantId: "tenant-test",
    readHealth: async () => [
      { platform: "facebook", status: "ok", reason_text: "Facebook Page answered its read-only account check — this login is working.", fix_url: "/connected-accounts?connect=facebook", last_ok_at: "2026-12-27T09:00:00.000Z", checked_at: "2026-12-27T09:00:00.000Z" },
      { platform: "social-youtube", status: "needs_reconnect", reason_text: "YouTube refused the saved login (invalid_grant).", fix_url: "/connected-accounts?connect=social-youtube", last_ok_at: "2026-12-20T09:00:00.000Z", checked_at: "2026-12-27T09:00:00.000Z" },
    ],
  });
  assert.equal(stored.ok, true);
  assert.equal(stored.fromStore, true);
  assert.equal(stored.results.length, 9);
  const facebook = stored.results.find((row) => row.id === "facebook-page");
  assert.equal(facebook.status, "ok");
  assert.equal(facebook.lastOkAt, "2026-12-27T09:00:00.000Z");
  const youtube = stored.results.find((row) => row.id === "youtube");
  assert.match(youtube.reason, /Testing mode|invalid_grant/);
  assert.equal(youtube.lastOkAt, "2026-12-20T09:00:00.000Z");
  const threads = stored.results.find((row) => row.id === "threads");
  assert.equal(threads.reasonCode, "not_checked_yet");
  assert.match(threads.reason, /has not been checked yet/);
  assert.equal(stored.needsYou, 1);
  assert.match(stored.note, /Amazon, Etsy and TikTok Shop are not used/);
});

test("the new check route is owner-guarded, read-only, and wired to a Buddy tool", async () => {
  const route = fs.readFileSync(path.join(__dirname, "../pages/api/buddy/social-check.js"), "utf8");
  assert.match(route, /requireOwnerSession\(req, res\)/, "the live check is owner-only");
  assert.match(route, /requireSession\(req, res\)/, "reading saved results needs a signed-in session");
  assert.match(route, /nothing is ever posted/i);
  assert.equal(/accessToken|refresh_token|ACCESS_TOKEN/.test(route), false, "the route never touches a token");

  const tools = loadTsModule("lib/buddy/tools.ts");
  assert.ok(tools.BUDDY_TOOL_NAMES.includes("social_account_checks"));
  assert.deepEqual(tools.BUDDY_TOOL_ROUTES.social_account_checks, ["/api/buddy/social-check"]);
  assert.match(tools.TOOL_HELP, /- social_account_checks \{"action":"read\|check"\}/);

  const storedOut = await tools.runTool("social_account_checks", {}, {
    readSocialAccountChecks: async () => ({
      ok: true,
      results: [{ id: "youtube", label: "YouTube", status: "needs_reconnect", reason: "Google app is probably still in Testing mode", fixUrl: "/connected-accounts?connect=social-youtube", lastOkAt: "2026-12-20T09:00:00.000Z", checkedAt: "2026-12-27T09:00:00.000Z" }],
    }),
  });
  assert.equal(storedOut.result.fromStore, true);
  assert.equal(storedOut.result.accounts[0].label, "YouTube");
  assert.match(storedOut.result.accounts[0].reason, /Testing mode/);
  assert.equal(storedOut.links[0].path, "/connected-accounts");

  const checkOut = await tools.runTool("social_account_checks", { action: "check" }, {
    runSocialAccountChecks: async () => runChecks().then(({ report }) => report),
  });
  assert.equal(checkOut.result.checked, 9);
  assert.equal(checkOut.result.working, 8);
  assert.match(checkOut.result.note, /nothing was posted/);
  assert.equal(JSON.stringify(checkOut.result).includes("fake-"), false);

  // A non-owner never gets a live check.
  const refused = await tools.runTool("social_account_checks", { action: "check" }, {});
  assert.match(refused.result.error, /only available to the workspace owner/);

  const parity = require("../lib/buddy/parity");
  assert.deepEqual(parity.COVERED_READ_ROUTES["/api/buddy/social-check"], ["social_account_checks", "posting_phone_alerts"]);
});

test("a failing check still maps to plain words and never to a raw provider error", () => {
  const account = { label: "TikTok", probe: "tiktok" };
  assert.equal(plainVerdict({ account, error: Object.assign(new Error("HTTP 401"), { statusCode: 401 }) }).reasonCode, "expired");
  assert.equal(plainVerdict({ account, error: Object.assign(new Error("forbidden"), { statusCode: 403 }) }).reasonCode, "needs_sign_in_again");
  assert.equal(plainVerdict({ account, error: new Error("network timeout") }).status, STATUS.DOWN);
  assert.equal(plainVerdict({ account: { label: "YouTube", probe: "youtube" }, error: new Error("HTTP 400"), youtubeRefused: true }).reasonCode, "app_in_testing_mode");
  for (const key of Object.keys(PROBES)) assert.equal(typeof PROBES[key].url, "function");
});

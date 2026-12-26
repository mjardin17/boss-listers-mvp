"use strict";
// Key Keeper Step 4: phone alerts are driven only by Step 2's real, read-only
// posting checks. All provider and Resend replies are fake; no site is posted to.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");
const ts = require("typescript");
const {
  FACEBOOK_PAGE_SIGNIN, BLUESKY_SIGNIN, POSTING_ALERT_WINDOW_MS,
  postingAccountForId, postingFixUrl, postingAlertKind, isPostingKeeperId,
  isPostingCheckerTransition, sendPostingAccountPhoneAlerts,
  sendConnectionKeeperPhoneAlerts, runPostingAccountPhoneCheck,
  readPostingPhoneAlertHistory,
} = require("../lib/connectionKeeperAlerts");
const { POSTING_ACCOUNTS, runPostingAccountChecks } = require("../lib/socialAccountProbes");
const { runScheduledSocialChecks } = require("../lib/socialConnectionMonitor");
const { statePath, readState } = require("../lib/checker/alerts");
const { loadTsModule } = require("./helpers/load-ts");

const NOW = Date.parse("2026-12-25T09:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;
const ENV = {
  RESEND_API_KEY: "fixture-resend", STOCK_ALERT_FROM_EMAIL: "alerts@example.test",
  CHECKER_ALERT_EMAIL: "phone@example.test", APP_URL: "https://boss.example.test",
};
const MONITOR_ENV = { ...ENV, SUPABASE_URL: "https://db.example.test", SUPABASE_SERVICE_ROLE_KEY: "fixture-service", SECRET_KEY: "fixture-encryption", PLATFORM_OWNER_TENANT_ID: "owner-tenant" };
const json = (data, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => data, text: async () => JSON.stringify(data) });

function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "keeper-step4-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, "alerts.json");
}

function delivery({ fail = false } = {}) {
  const requests = [];
  let fails = fail;
  const fetchImpl = async (url, options = {}) => {
    assert.equal(String(url), "https://api.resend.com/emails", "only the existing phone sender may receive a POST");
    assert.equal(options.method, "POST");
    assert.match(options.headers.Authorization, /^Bearer fixture-resend$/);
    assert.match(options.headers["Idempotency-Key"], /^boss-checker-/);
    const body = JSON.parse(options.body);
    assert.deepEqual(body.to, [ENV.CHECKER_ALERT_EMAIL]);
    requests.push({ body, headers: options.headers });
    return json({}, fails ? 503 : 200);
  };
  return { requests, fetchImpl, fail: (value) => { fails = value; } };
}

function row(id, status = "needs_reconnect", reasonCode = "expired", extra = {}) {
  const account = postingAccountForId(id);
  return { id, label: account?.label || id, platform: account?.healthPlatform || id, status, reasonCode,
    reason: status === "ok" ? `${account?.label || id} is working again.` : `${account?.label || id} login expired or was revoked. Reconnect once.`,
    fixUrl: account?.fixUrl || "/connected-accounts", checkedAt: new Date(NOW).toISOString(), ...extra };
}

function monitorOptions(overrides = {}) {
  return {
    env: MONITOR_ENV, now: NOW,
    restImpl: async (_env, method, url) => method === "GET" && url.startsWith("/social_media_credentials") ? [{ user_id: "owner", platform: "twitter" }] : [],
    getCredentials: async () => ({ accessToken: "fixture-access", refreshToken: "fixture-refresh", expiresAt: NOW + 30 * DAY }),
    refresh: async () => ({ accessToken: "fixture-access", refreshToken: "fixture-refresh", expiresAt: NOW + 30 * DAY }),
    profileFetchers: { twitter: async () => ({ identifier: "owner" }) },
    saveHealth: async () => ({}),
    ...overrides,
  };
}

function routeWith(stubs = {}) {
  const filename = path.resolve(__dirname, "../pages/api/buddy/social-check.js");
  const source = fs.readFileSync(filename, "utf8");
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
  const mod = new Module(filename, module);
  mod.filename = filename;
  mod.paths = Module._nodeModulePaths(path.dirname(filename));
  const originalRequire = mod.require.bind(mod);
  mod.require = (id) => Object.hasOwn(stubs, id) ? stubs[id] : originalRequire(id);
  mod._compile(compiled, filename);
  return mod.exports.default;
}

function response() {
  return { code: null, body: null, headers: {}, status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; }, setHeader(key, value) { this.headers[key] = value; return this; } };
}

test("real Step 2 GETs drive plain phone emails; each site is limited to a rolling 24 hours", async (t) => {
  const filePath = temp(t);
  const phone = delivery();
  const account = POSTING_ACCOUNTS.find((item) => item.id === "x");
  const requests = [];
  let status = 401;
  const fetchImpl = async (url, options) => {
    assert.match(String(url), /^https:\/\/api\.twitter\.com\/2\/users\/me$/);
    assert.equal(options.method, "GET", "a posting check must never post");
    assert.equal(options.headers.Authorization, "Bearer fixture-x");
    requests.push(String(url));
    return json(status === 200 ? { data: { id: "fixture-id", username: "fixture-owner" } } : { title: "Unauthorized" }, status);
  };
  const check = (now) => runPostingAccountPhoneCheck({ env: ENV, now, fetchImpl, alertFetchImpl: phone.fetchImpl, alertFilePath: filePath, userId: "owner", tenantId: "owner-tenant", runPostingChecks: (opts) => runPostingAccountChecks({ ...opts, accounts: [account], getStored: async () => ({ accessToken: "fixture-x" }), readHealth: async () => [], saveHealth: async () => ({}) }) });
  const first = await check(NOW);
  assert.equal(first.report.results[0].status, "needs_reconnect");
  assert.deepEqual(first.alerts.sent, ["x"]);
  assert.deepEqual((await check(NOW + 1)).alerts.duplicate, ["x"]);
  assert.deepEqual((await check(NOW + DAY - 1)).alerts.duplicate, ["x"]);
  assert.deepEqual((await check(NOW + DAY)).alerts.sent, ["x"]);
  assert.equal(phone.requests.length, 2);
  assert.match(phone.requests[0].body.subject, /X \(Twitter\).*login needs attention/);
  assert.match(phone.requests[0].body.text, /The saved X \(Twitter\) login expired or was revoked/);
  assert.match(phone.requests[0].body.text, /Tap once to reconnect: https:\/\/boss\.example\.test\/key-station\?site=social-twitter&mode=reconnect/);
  assert.match(phone.requests[0].body.text, /nothing was posted/i);
  assert.doesNotMatch(JSON.stringify(phone.requests.map((request) => request.body)), /fixture-x|fixture-access|Unauthorized|HTTP 401|Bearer fixture/);
  assert.equal(requests.length, 4);
  assert.equal(POSTING_ALERT_WINDOW_MS, DAY);
  status = 200;
  const recovery = await check(NOW + DAY + 1);
  assert.deepEqual(recovery.alerts.recovered, ["x"]);
  assert.match(phone.requests[2].body.subject, /working again/i);
  assert.match(phone.requests[2].body.text, /No action is needed/);
  assert.deepEqual((await check(NOW + DAY + 2)).alerts.skipped, ["x"]);
  assert.equal(phone.requests.length, 3);
});

test("separate sites are independent and recovery is immediate but never duplicated", async (t) => {
  const filePath = temp(t);
  const phone = delivery();
  const options = { env: ENV, filePath, fetchImpl: phone.fetchImpl };
  const broken = row("instagram", "needs_reconnect", "needs_sign_in_again");
  const x = row("x");
  assert.deepEqual((await sendPostingAccountPhoneAlerts([broken, x, broken], { ...options, now: NOW })).sent, ["instagram", "x"]);
  assert.deepEqual((await sendPostingAccountPhoneAlerts([broken], { ...options, now: NOW + 1 })).duplicate, ["instagram"]);
  assert.deepEqual((await sendPostingAccountPhoneAlerts([row("instagram", "ok", null)], { ...options, now: NOW + 2 })).recovered, ["instagram"]);
  assert.deepEqual((await sendPostingAccountPhoneAlerts([row("instagram", "ok", null)], { ...options, now: NOW + 3 })).skipped, ["instagram"]);
  assert.deepEqual((await sendPostingAccountPhoneAlerts([broken], { ...options, now: NOW + 4 })).duplicate, ["instagram"], "a rebreak in the same 24h does not send another broken alert");
  assert.deepEqual((await sendPostingAccountPhoneAlerts([row("instagram", "ok", null)], { ...options, now: NOW + 5 })).skipped, ["instagram"]);
  assert.deepEqual((await sendPostingAccountPhoneAlerts([row("youtube", "ok", null)], { ...options, now: NOW + 6 })).skipped, ["youtube"], "no recovery without a prior posting alert");
  assert.equal(phone.requests.length, 3);
  const history = readPostingPhoneAlertHistory({ env: ENV, filePath });
  assert.equal(history.alerts.find((item) => item.id === "instagram").status, "recovered");
  assert.equal(history.alerts.find((item) => item.id === "instagram").lastBrokenAt, new Date(NOW).toISOString());
  assert.equal(history.alerts.find((item) => item.id === "instagram").lastRecoveredAt, new Date(NOW + 2).toISOString());
});

test("unreachable, unconnected, unused, Trial, and app-access rows never alert or clear a prior failure", async (t) => {
  const filePath = temp(t);
  const phone = delivery();
  const options = { env: ENV, filePath, fetchImpl: phone.fetchImpl };
  const falseRows = [row("x", "down", "unreachable"), row("x", "not_connected", "no_saved_login"), row("x", "needs_reconnect", "unreachable"), row("x", "ok", "unreachable"), row("pinterest", "needs_reconnect", "trial"), row("pinterest", "needs_reconnect", "app_access"), row("pinterest", "needs_reconnect", "missing_board"), row("bluesky", "not_connected", "not_connected"), row("amazon", "broken", null), row("etsy", "expired", null), row("tiktok-shop", "broken", null), row("social-amazon", "broken", null)];
  assert.deepEqual((await sendPostingAccountPhoneAlerts(falseRows, { ...options, now: NOW })).sent, []);
  assert.equal(phone.requests.length, 0);
  assert.deepEqual((await sendPostingAccountPhoneAlerts([row("x")], { ...options, now: NOW + 1 })).sent, ["x"]);
  assert.deepEqual((await sendPostingAccountPhoneAlerts(falseRows, { ...options, now: NOW + 2 })).recovered, []);
  assert.equal(phone.requests.length, 1);
  assert.equal(readPostingPhoneAlertHistory({ env: ENV, filePath }).alerts.find((item) => item.id === "x").status, "broken");
  assert.deepEqual((await sendPostingAccountPhoneAlerts([row("bluesky")], { ...options, now: NOW + 3 })).sent, ["bluesky"], "a real saved Bluesky refusal can alert; an unconnected Bluesky never does");
  assert.equal(phone.requests[1].body.text.includes(BLUESKY_SIGNIN), true);
});

test("Pinterest missing board is working, not a failed login; its real recovery keeps the board link", async (t) => {
  const filePath = temp(t);
  const phone = delivery();
  const options = { env: ENV, filePath, fetchImpl: phone.fetchImpl };
  assert.deepEqual((await sendPostingAccountPhoneAlerts([row("pinterest", "needs_reconnect", "missing_board")], { ...options, now: NOW })).sent, []);
  assert.deepEqual((await sendPostingAccountPhoneAlerts([row("pinterest", "needs_reconnect", "missing_permission", { fixUrl: "https://developers.pinterest.com/apps/" })], { ...options, now: NOW + 1 })).sent, ["pinterest"]);
  assert.match(phone.requests[0].body.text, /https:\/\/developers\.pinterest\.com\/apps\//);
  assert.equal(readPostingPhoneAlertHistory({ env: ENV, filePath }).alerts[0].reconnectUrl, "https://developers.pinterest.com/apps/");
  assert.deepEqual((await sendPostingAccountPhoneAlerts([row("pinterest", "needs_reconnect", "missing_board")], { ...options, now: NOW + 2 })).recovered, ["pinterest"]);
  assert.match(phone.requests[1].body.subject, /Pinterest is working again/);
  assert.deepEqual((await sendPostingAccountPhoneAlerts([row("pinterest", "needs_reconnect", "missing_board")], { ...options, now: NOW + 3 })).skipped, ["pinterest"]);
  assert.equal(postingFixUrl(postingAccountForId("pinterest"), { fixUrl: "/connected-accounts?connect=pinterest&boardsWrite=1" }), "/key-station?site=pinterest&mode=reconnect");
  assert.equal(postingFixUrl(postingAccountForId("pinterest"), { fixUrl: "https://evil.example.test" }), "/key-station?site=pinterest&mode=reconnect");
});

test("provider failures can be retried and do not record a delivery or fabricate recovery", async (t) => {
  const filePath = temp(t);
  const phone = delivery({ fail: true });
  const options = { env: ENV, filePath, fetchImpl: phone.fetchImpl };
  const failed = await sendPostingAccountPhoneAlerts([row("youtube", "needs_reconnect", "app_in_testing_mode", { reason: "YouTube refused the saved login (invalid_grant). The Google app is probably still in Testing mode, where Google lets refresh tokens die after 7 days. Set the Google app to In production, then reconnect YouTube once." })], { ...options, now: NOW });
  assert.deepEqual(failed.sent, []);
  assert.equal(failed.errors.length, 1);
  assert.deepEqual(readPostingPhoneAlertHistory({ env: ENV, filePath }).alerts, []);
  phone.fail(false);
  assert.deepEqual((await sendPostingAccountPhoneAlerts([row("youtube", "ok", null)], { ...options, now: NOW + 1 })).recovered, []);
  assert.deepEqual((await sendPostingAccountPhoneAlerts([row("youtube", "needs_reconnect", "app_in_testing_mode", { reason: "YouTube refused the saved login (invalid_grant). The Google app is probably still in Testing mode, where Google lets refresh tokens die after 7 days." })], { ...options, now: NOW + 2 })).sent, ["youtube"]);
  assert.doesNotMatch(phone.requests[1].body.text, /invalid[_ ]grant/i);
  assert.match(phone.requests[1].body.text, /Google app is probably still in Testing mode/);
  assert.match(phone.requests[1].body.text, /7 days/);
  assert.doesNotMatch(JSON.stringify(readPostingPhoneAlertHistory({ env: ENV, filePath })), /fixture-resend|phone@example|alerts@example|invalid_grant/);
});

test("missing phone configuration is honest and public URL fallbacks stay tappable", async (t) => {
  const filePath = temp(t);
  let calls = 0;
  const out = await sendPostingAccountPhoneAlerts([row("threads")], { env: {}, filePath, fetchImpl: async () => { calls++; return json({}); }, now: NOW });
  assert.equal(out.configured, false);
  assert.deepEqual(out.sent, []);
  assert.equal(calls, 0);
  assert.match(readPostingPhoneAlertHistory({ env: {}, filePath }).note, /Phone delivery is not configured/);
  const phone = delivery();
  const env = { ...ENV, APP_URL: "", RENDER_EXTERNAL_URL: "boss.example.test" };
  await sendPostingAccountPhoneAlerts([row("threads")], { env, filePath, fetchImpl: phone.fetchImpl, now: NOW });
  assert.match(phone.requests[0].body.text, /https:\/\/boss\.example\.test\/key-station\?site=social-threads&mode=reconnect/);
});

test("concurrent callers cannot duplicate a posting alert in one process", async (t) => {
  const filePath = temp(t);
  const phone = delivery();
  const outputs = await Promise.all(Array.from({ length: 6 }, () => sendPostingAccountPhoneAlerts([row("threads")], { env: ENV, filePath, fetchImpl: phone.fetchImpl, now: NOW })));
  assert.equal(outputs.filter((item) => item.sent.includes("threads")).length, 1);
  assert.equal(outputs.filter((item) => item.duplicate.includes("threads")).length, 5);
  assert.equal(phone.requests.length, 1);
  assert.equal(readState(filePath)["keeper:posting:threads"].status, "broken");
});

test("the scheduled pass never lets generic social failures or recoveries masquerade as Step 2", async (t) => {
  const filePath = temp(t);
  const phone = delivery();
  const options = monitorOptions({ alertFilePath: filePath, alertFetchImpl: phone.fetchImpl, sendLegacyAlerts: sendConnectionKeeperPhoneAlerts,
    profileFetchers: { twitter: async () => { throw Object.assign(new Error("HTTP 401 unauthorized"), { statusCode: 401 }); } } });
  const down = await runScheduledSocialChecks({ ...options, runPostingChecks: async () => ({ ok: true, results: [row("x", "down", "unreachable")] }) });
  assert.equal(down.results.find((item) => item.platform === "twitter").status, "needs_reconnect");
  assert.deepEqual(down.alerts.sent, []);
  assert.deepEqual(down.alerts.recovered, []);
  const broken = await runScheduledSocialChecks({ ...options, runPostingChecks: async () => ({ ok: true, results: [row("x")] }) });
  assert.deepEqual(broken.alerts.sent, ["x"]);
  const genericOk = await runScheduledSocialChecks({ ...options, profileFetchers: { twitter: async () => ({ identifier: "owner" }) }, runPostingChecks: async () => ({ ok: true, results: [row("x", "down", "unreachable")] }) });
  assert.deepEqual(genericOk.alerts.recovered, []);
  assert.equal(readPostingPhoneAlertHistory({ env: MONITOR_ENV, filePath }).alerts[0].status, "broken");
  const realOk = await runScheduledSocialChecks({ ...options, runPostingChecks: async () => ({ ok: true, results: [row("x", "ok", null)] }) });
  assert.deepEqual(realOk.alerts.recovered, ["x"]);
  assert.equal(phone.requests.length, 2);
});

test("hourly Step 2 still runs when generic monitoring config is missing", async (t) => {
  const filePath = temp(t);
  const phone = delivery();
  const out = await runScheduledSocialChecks({ env: ENV, now: NOW, alertFilePath: filePath, alertFetchImpl: phone.fetchImpl, runPostingChecks: async () => ({ ok: true, results: [row("facebook-page")] }) });
  assert.equal(out.ok, false);
  assert.deepEqual(out.alerts.sent, ["facebook-page"]);
  assert.equal(phone.requests.length, 1);
  assert.match(phone.requests[0].body.text, /Meta Graph API Explorer/);
  assert.match(phone.requests[0].body.text, /https:\/\/developers\.facebook\.com\/tools\/explorer\//);
  assert.equal(postingFixUrl(postingAccountForId("facebook-page")), FACEBOOK_PAGE_SIGNIN);
});

test("generic 3-day warning is retained only when Step 2 verifies the same login", async (t) => {
  const filePath = temp(t);
  const phone = delivery();
  const credentials = { accessToken: "fixture-access", expiresAt: NOW + DAY, refreshToken: null };
  const options = monitorOptions({ alertFilePath: filePath, alertFetchImpl: phone.fetchImpl, sendLegacyAlerts: sendConnectionKeeperPhoneAlerts, getCredentials: async () => credentials, refresh: async () => credentials });
  const down = await runScheduledSocialChecks({ ...options, runPostingChecks: async () => ({ ok: true, results: [row("x", "down", "unreachable")] }) });
  assert.deepEqual(down.alerts.sent, []);
  const verified = await runScheduledSocialChecks({ ...options, runPostingChecks: async () => ({ ok: true, results: [row("x", "ok", null)] }) });
  assert.equal(verified.alerts.sent.includes("social-twitter"), true);
  assert.match(phone.requests[0].body.subject, /expires soon/i);
  assert.equal(phone.requests.length, 1);
  await sendPostingAccountPhoneAlerts([row("x")], { env: MONITOR_ENV, filePath, fetchImpl: phone.fetchImpl, now: NOW + 1 });
  await sendPostingAccountPhoneAlerts([row("x", "ok", null)], { env: MONITOR_ENV, filePath, fetchImpl: phone.fetchImpl, now: NOW + 2 });
  const afterPostingRecovery = phone.requests.length;
  const genericRecovery = await sendConnectionKeeperPhoneAlerts([{ id: "social-twitter", status: "ok", warningRecoveryOnly: true }], { env: MONITOR_ENV, filePath, fetchImpl: phone.fetchImpl, now: NOW + 3 });
  assert.deepEqual(genericRecovery.recovered, [], "a prior generic warning must not send a second recovery after Step 2 recovered");
  assert.equal(phone.requests.length, afterPostingRecovery);
});

test("generic Checker and Morning Run posting collisions are isolated without changing generic severity", async (t) => {
  assert.equal(isPostingCheckerTransition({ id: "social:youtube", detail: "Google app issue" }), true);
  assert.equal(isPostingCheckerTransition({ id: "social:facebook", detail: "generic OAuth" }), true);
  assert.equal(isPostingCheckerTransition({ id: "connection:owner", detail: "Social login needs attention: twitter." }), true);
  assert.equal(isPostingCheckerTransition({ id: "connection:owner", detail: "At least one real account probe passed." }, false, { detail: "Social login needs attention: twitter." }), true);
  assert.equal(isPostingCheckerTransition({ id: "connection:owner", detail: "Scheduled connection checks are stale for Twitter." }), true);
  assert.equal(isPostingCheckerTransition({ id: "connection:owner", detail: "Scheduled connection checks are stale for eBay account." }), false);
  assert.equal(isPostingCheckerTransition({ id: "connection:owner", detail: "Scheduled connection checks are stale for Twitter." }, true), true);
  assert.equal(isPostingCheckerTransition({ id: "connection:owner", detail: "A previously connected marketplace or social account did not pass its live read-only check." }), true);
  assert.equal(isPostingCheckerTransition({ id: "connection:owner", detail: "A previously connected marketplace or social account did not pass its live read-only check." }, true), false);
  assert.equal(isPostingCheckerTransition({ id: "channel:ebay", detail: "eBay failed." }), false);
  for (const id of ["social-twitter", "social-pinterest", "social-facebook", "social-unknown", "instagram", "pinterest", "facebook", "x", "youtube", "bluesky"]) assert.equal(isPostingKeeperId(id), true, id);
  for (const id of ["ebay", "whatnot-account", "etsy", "amazon", "tiktok-shop"]) assert.equal(isPostingKeeperId(id), false, id);
  const checker = fs.readFileSync(path.join(__dirname, "../pages/api/checker.ts"), "utf8");
  assert.match(checker, /isPostingCheckerTransition\(result, marketplaceIssue, type === "recovered" \? previous\[result.id\] : null\)/);
  assert.match(checker, /requirePreviousStatus: "broken"/);
  const morning = fs.readFileSync(path.join(__dirname, "../pages/api/cron/morning-run.ts"), "utf8");
  assert.match(morning, /!isPostingKeeperId\(id\)/);
  assert.match(morning, /channels\.filter\(\(c: any\) => nonPosting\(c.id\)\)/);
  const filePath = temp(t);
  const phone = delivery();
  await sendConnectionKeeperPhoneAlerts([{ id: "social-pinterest", status: "broken" }], { env: ENV, filePath, fetchImpl: phone.fetchImpl });
  await sendConnectionKeeperPhoneAlerts([{ id: "social-pinterest", status: "missing_scope" }], { env: ENV, filePath, fetchImpl: phone.fetchImpl });
  assert.equal(phone.requests.length, 2, "generic Keeper still escalates a worse problem");
  assert.deepEqual(Object.keys(readState(filePath)), ["keeper:social-pinterest"]);
  await sendPostingAccountPhoneAlerts([row("pinterest")], { env: ENV, filePath, fetchImpl: phone.fetchImpl, now: NOW });
  const before = phone.requests.length;
  const bare = await sendConnectionKeeperPhoneAlerts([{ id: "pinterest", status: "ok" }], { env: ENV, filePath, fetchImpl: phone.fetchImpl, now: NOW + 1 });
  assert.deepEqual(bare.recovered, []);
  assert.equal(phone.requests.length, before);
  assert.equal(readPostingPhoneAlertHistory({ env: ENV, filePath }).alerts[0].status, "broken");
});

test("history and Buddy expose only safe delivery facts, fix links and owner-only actions", async (t) => {
  const filePath = temp(t);
  const phone = delivery();
  await sendPostingAccountPhoneAlerts([row("facebook-page", "needs_reconnect", "expired", { identifier: "fixture-hidden", accessToken: "fixture-secret" })], { env: ENV, filePath, fetchImpl: phone.fetchImpl, now: NOW });
  const history = readPostingPhoneAlertHistory({ env: ENV, filePath });
  assert.equal(history.configured, true);
  assert.equal(history.publicLinkConfigured, true);
  assert.equal(history.alerts[0].reconnectUrl, FACEBOOK_PAGE_SIGNIN);
  assert.doesNotMatch(JSON.stringify(history), /fixture|phone@example|alerts@example|RESEND|accessToken/);
  const tools = loadTsModule("lib/buddy/tools.ts");
  assert.ok(tools.BUDDY_TOOL_NAMES.includes("posting_phone_alerts"));
  assert.deepEqual(tools.BUDDY_TOOL_ROUTES.posting_phone_alerts, ["/api/buddy/social-check"]);
  assert.match(tools.TOOL_HELP, /posting_phone_alerts.*owner-only phone alert history/);
  const read = await tools.runTool("posting_phone_alerts", {}, { readPostingPhoneAlerts: async () => ({ ...history, accessToken: "fixture-secret" }) });
  assert.equal(read.result.alerts[0].id, "facebook-page");
  assert.ok(read.links.some((item) => item.path === FACEBOOK_PAGE_SIGNIN));
  assert.doesNotMatch(JSON.stringify(read), /fixture-secret|phone@example|alerts@example/);
  const check = await tools.runTool("posting_phone_alerts", { action: "check" }, { runPostingPhoneAlerts: async () => ({ report: { ok: true, results: [row("pinterest", "needs_reconnect", "missing_board")] }, alerts: { sent: [], recovered: [], duplicate: [] } }) });
  assert.equal(check.result.accounts[0].id, "pinterest");
  assert.equal(check.links.some((item) => item.label === "Reconnect Pinterest"), false, "a board picker issue is not a failed login");
  assert.match(check.result.note, /nothing was posted/i);
  const denied = await tools.runTool("posting_phone_alerts", {}, {});
  assert.match(denied.result.error, /only available to the workspace owner/);
  const secret = await tools.runTool("posting_phone_alerts", { action: "read", accessToken: "fixture-secret" }, { readPostingPhoneAlerts: async () => { throw new Error("must not run"); } });
  assert.match(secret.result.error, /Passwords, verification codes, and CAPTCHAs stay a human step/);
  assert.equal(statePath({ DATA_DIR: "/var/data/store" }), path.join("/var/data/store", "checker-alert-state.json"));
  assert.equal(statePath({ CHECKER_ALERT_STATE_FILE: "/custom/alerts.json" }), "/custom/alerts.json");
});

test("Buddy routes explicit phone alert requests without a model and never invents a delivery", async () => {
  const { routeIntent } = require("../lib/buddy/intentRouter");
  const brain = loadTsModule("lib/buddy/brain.ts");
  assert.equal(routeIntent("show my posting phone alerts").id, "posting_phone_alerts");
  assert.equal(routeIntent("phone alert history").id, "posting_phone_alerts");
  assert.equal(routeIntent("post this on eBay"), null);
  const calls = [];
  const deps = { readPostingPhoneAlerts: async () => { calls.push("read"); return { ok: true, configured: true, alerts: [] }; }, runPostingPhoneAlerts: async () => { calls.push("check"); return { report: { ok: true, results: [] }, alerts: { sent: [], recovered: [], duplicate: [] } }; } };
  const context = { lessons: [], allowPaid: false };
  const read = await brain.buddyTurn([{ role: "user", text: "show my posting phone alerts" }], context, deps);
  assert.equal(read.workflow, "posting_phone_alerts");
  assert.match(read.reply, /No posting-login phone alerts have been sent yet/);
  const live = await brain.buddyTurn([{ role: "user", text: "run the posting phone alerts check now" }], context, deps);
  assert.match(live.reply, /0 phone alerts sent/);
  assert.deepEqual(calls, ["read", "check"]);
});

test("the existing API guards owner-only phone history/live POST and returns real alert summaries", async () => {
  const calls = [];
  const session = { tenantId: "owner-tenant", userId: "owner" };
  const handler = routeWith({
    "../../../lib/requireSession": { requireSession: async () => { calls.push("session"); return session; }, requireOwnerSession: async () => { calls.push("owner"); return session; } },
    "../../../lib/socialAccountProbes": { readStoredAccountChecks: async () => { calls.push("stored"); return { ok: true, results: [] }; }, runPostingAccountChecks: async () => { throw new Error("helper must own this call"); } },
    "../../../lib/connectionKeeperAlerts": { readPostingPhoneAlertHistory: () => { calls.push("history"); return { ok: true, alerts: [] }; }, runPostingAccountPhoneCheck: async (opts) => { calls.push("check"); assert.equal(opts.userId, "owner"); assert.equal(opts.tenantId, "owner-tenant"); return { report: { ok: true, results: [] }, alerts: { sent: ["x"] } }; } },
  });
  const history = response();
  await handler({ method: "GET", query: { alerts: "1" } }, history);
  assert.equal(history.code, 200);
  assert.deepEqual(history.body.alerts, []);
  const stored = response();
  await handler({ method: "GET", query: {} }, stored);
  assert.equal(stored.code, 200);
  const live = response();
  await handler({ method: "POST", query: {} }, live);
  assert.equal(live.code, 200);
  assert.deepEqual(live.body.alerts.sent, ["x"]);
  assert.deepEqual(calls, ["owner", "history", "session", "stored", "owner", "check"]);
});

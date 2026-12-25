"use strict";
// Pinterest Step 3: fake HTTP only. No real Pinterest, Supabase, or pin posting.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const ts = require("typescript");
const pinterest = require("../lib/pinterestTenant");
const { decryptToken } = require("../lib/tokenManager");

const fixture = "fixture";
const tenant = "tenant-a";
const user = "user-a";
const origin = "https://shop.test";
const callback = `${origin}/api/channels/pinterest/callback`;
const boardA = { id: "board-1", name: "Vintage Finds", owner: { username: "fixture-shop" } };
const boardB = { id: "board-2", name: "Trading Cards" };
const scopes = ["boards:read", "pins:read", "pins:write"];

function route(relative, dependencies = {}) {
  const filename = path.join(__dirname, "..", relative);
  const source = fs.readFileSync(filename, "utf8");
  const output = ts.transpileModule(source, { fileName: filename, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true } }).outputText;
  const mod = new Module(filename, module);
  mod.filename = filename;
  mod.paths = Module._nodeModulePaths(path.dirname(filename));
  const original = mod.require.bind(mod);
  mod.require = (name) => Object.hasOwn(dependencies, name) ? dependencies[name] : original(name);
  mod._compile(output, filename);
  return mod.exports.default;
}

function request({ method = "GET", query = {}, body = {}, headers = {}, role = "owner" } = {}) {
  const req = { method, query, body, headers: { host: "shop.test", authorization: `Bearer ${fixture}-${role}`, ...headers } };
  const res = { statusCode: 200, headers: {}, status(code) { this.statusCode = code; return this; }, json(value) { this.body = value; return this; }, redirect(code, url) { this.statusCode = code; this.location = url; return this; }, setHeader(name, value) { this.headers[name] = value; } };
  return { req, res };
}

function fake(t, options = {}) {
  const keys = ["SUPABASE_URL", "SUPABASE_ANON_KEY", "SUPABASE_SERVICE_ROLE_KEY", "SECRET_KEY", "PLATFORM_OWNER_TENANT_ID", "PINTEREST_APP_ID", "PINTEREST_APP_SECRET", "PINTEREST_API_ENV", "PINTEREST_REDIRECT_URI", "PINTEREST_ACCESS_TOKEN", "PINTEREST_TOKEN", "PINTEREST_BOARD_ID", "PINTEREST_ADS_ACCOUNT", "PINTEREST_ADS_TOKEN", "ADS_AUDIENCES", "IG_ACCESS_TOKEN", "FB_ACCESS_TOKEN", "YOUTUBE_ACCESS_TOKEN", "SHELFLINE_URL", "SHELFLINE_KEY"];
  const saved = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  const oldFetch = global.fetch;
  const values = { SUPABASE_URL: "https://db.test", SUPABASE_ANON_KEY: fixture, SUPABASE_SERVICE_ROLE_KEY: fixture, SECRET_KEY: fixture, PLATFORM_OWNER_TENANT_ID: tenant, PINTEREST_APP_ID: fixture, PINTEREST_APP_SECRET: fixture, PINTEREST_API_ENV: "standard", PINTEREST_REDIRECT_URI: callback };
  for (const key of keys) delete process.env[key];
  Object.assign(process.env, values, options.env || {});
  const calls = [];
  const states = new Map();
  let row = options.row || null;
  let tokenStatus = options.tokenStatus || 200;
  let tokenBody = options.tokenBody || { access_token: "fixture-access", refresh_token: "fixture-refresh", scope: scopes.join(",") };
  const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
  global.fetch = async (url, init = {}) => {
    const target = new URL(String(url));
    const method = init.method || "GET";
    calls.push({ url: target.toString(), method, headers: init.headers || {}, body: init.body });
    if (target.hostname === "db.test" && target.pathname === "/auth/v1/user") return json({ id: user });
    if (target.hostname === "db.test" && target.pathname === "/rest/v1/tenant_members") {
      const role = String(init.headers?.Authorization || "").endsWith("fixture-member") ? "member" : "owner";
      return json([{ tenant_id: tenant, role }]);
    }
    if (target.hostname === "db.test" && target.pathname === "/rest/v1/oauth_states") {
      if (method === "POST") {
        const payload = JSON.parse(init.body);
        states.set(payload.state, payload);
        return json([payload]);
      }
      if (method === "DELETE") {
        const key = target.searchParams.get("state")?.slice(3);
        const value = states.get(key);
        if (value) states.delete(key);
        return json(value ? [value] : []);
      }
    }
    if (target.hostname === "db.test" && target.pathname === "/rest/v1/pinterest_connections") {
      if (method === "GET") return json(row ? [row] : []);
      if (method === "POST") { row = JSON.parse(init.body); return json([row]); }
      if (method === "DELETE") { row = null; return json([]); }
    }
    if (target.hostname === "api.pinterest.com" && target.pathname === "/v5/oauth/token" && method === "POST") return json(tokenBody, tokenStatus);
    if (target.hostname === "api.pinterest.com" && target.pathname === "/v5/boards" && method === "GET") {
      if (target.searchParams.get("page_size") === "1") return json({ items: [boardA] });
      if (target.searchParams.get("bookmark") === "next") return json({ items: [boardB], bookmark: "" });
      return json({ items: [boardA], bookmark: "next" });
    }
    if (target.hostname === "api.pinterest.com" && target.pathname === "/v5/pins" && method === "GET") return json({ items: [{ id: "pin-fixture", metrics: { impression: 42 }, link: "https://pinterest.test/pin/fixture" }] });
    if (target.hostname === "api.pinterest.com" && target.pathname === "/v5/pins" && method === "POST") return json({ id: "pin-fixture" });
    if (target.hostname === "api.pinterest.com" && target.pathname.startsWith("/v5/boards/") && method === "GET") {
      const id = target.pathname.split("/").pop();
      if (id === boardA.id || id === boardB.id) return json(id === boardA.id ? boardA : boardB);
      return json({ message: "not found" }, 404);
    }
    throw new Error(`Unexpected fake HTTP request: ${method} ${target}`);
  };
  t.after(() => {
    global.fetch = oldFetch;
    for (const key of keys) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });
  return { calls, states, get row() { return row; }, set tokenStatus(value) { tokenStatus = value; }, set tokenBody(value) { tokenBody = value; } };
}

async function invoke(handler, opts) {
  const { req, res } = request(opts);
  await handler(req, res);
  return res;
}

function storedRow(credentials) {
  const { encryptToken } = require("../lib/tokenManager");
  return { tenant_id: tenant, connected_by: user, encrypted_credentials: encryptToken(JSON.stringify(credentials), fixture), scopes: credentials.scopes?.join(",") || "", api_environment: credentials.apiEnvironment || "standard", updated_at: new Date().toISOString() };
}

function credentials(overrides = {}) {
  return { accessToken: "fixture-access", refreshToken: "fixture-refresh", expiresAt: Date.now() + 10 * 86400000, refreshTokenExpiresAt: Date.now() + 300 * 86400000, scopes, apiEnvironment: "standard", ...overrides };
}

test("connect and callback routes use one tenant-bound standard OAuth flow and encrypt both tokens", async (t) => {
  const http = fake(t);
  const connect = route("pages/api/channels/pinterest/connect.js");
  const callbackRoute = route("pages/api/channels/pinterest/callback.js");
  const start = await invoke(connect);
  assert.equal(start.statusCode, 200);
  const authUrl = new URL(start.body.authUrl);
  assert.equal(authUrl.origin + authUrl.pathname, "https://www.pinterest.com/oauth/");
  assert.equal(authUrl.searchParams.get("redirect_uri"), callback);
  assert.deepEqual(authUrl.searchParams.get("scope").split(","), scopes);
  const state = authUrl.searchParams.get("state");
  assert.equal(http.states.get(state).tenant_id, tenant);
  assert.equal(http.states.get(state).user_id, user);
  assert.equal(http.states.get(state).redirect_uri, callback);
  assert.equal(http.states.get(state).api_environment, "standard");
  assert.equal(start.body.authUrl.includes("fixture-refresh"), false);

  const finish = await invoke(callbackRoute, { query: { state, code: "fixture-code" }, headers: { authorization: "" } });
  assert.equal(finish.statusCode, 302);
  const back = new URL(finish.location);
  assert.equal(back.origin + back.pathname, `${origin}/connected-accounts`);
  assert.equal(back.searchParams.get("pinterest"), "connected");
  const token = http.calls.find((call) => call.url.endsWith("/oauth/token"));
  const form = new URLSearchParams(token.body.toString());
  assert.equal(form.get("grant_type"), "authorization_code");
  assert.equal(form.get("redirect_uri"), callback);
  assert.equal(form.get("continuous_refresh"), "true");
  assert.equal(form.has("client_secret"), false);
  assert.equal(token.headers.Authorization, `Basic ${Buffer.from(`${fixture}:${fixture}`).toString("base64")}`);
  const stored = JSON.parse(decryptToken(http.row.encrypted_credentials, fixture));
  assert.equal(stored.accessToken, "fixture-access");
  assert.equal(stored.refreshToken, "fixture-refresh");
  assert.equal(stored.expiresAt > Date.now() + 29 * 86400000, true);
  assert.equal(stored.refreshTokenExpiresAt > Date.now() + 364 * 86400000, true);
  assert.deepEqual(stored.scopes, scopes);
  assert.equal(JSON.stringify(http.row).includes("fixture-access"), false);
  assert.equal(JSON.stringify(http.row).includes("fixture-refresh"), false);
  assert.equal(http.calls.filter((call) => call.url.endsWith("/oauth/token")).length, 1);

  const replay = await invoke(callbackRoute, { query: { state, code: "fixture-code" } });
  assert.equal(replay.statusCode, 302);
  assert.equal(new URL(replay.location, origin).searchParams.get("pinterest_error"), "invalid_state");
  assert.equal(http.calls.filter((call) => call.url.endsWith("/oauth/token")).length, 1);
  assert.equal(http.calls.some((call) => call.url.includes("/pins")), false);
});

test("generic OAuth entry points delegate to the same Pinterest handlers", async (t) => {
  fake(t);
  const connect = route("pages/api/channels/pinterest/connect.js");
  const callbackRoute = route("pages/api/channels/pinterest/callback.js");
  const authorize = route("pages/api/oauth/authorize.js", { "../channels/pinterest/connect": { default: connect } });
  const genericCallback = route("pages/api/oauth/[platform]/callback.js", { "../../channels/pinterest/callback": { default: callbackRoute } });
  const start = await invoke(authorize, { query: { platform: "pinterest" } });
  assert.equal(start.statusCode, 200);
  const state = new URL(start.body.authUrl).searchParams.get("state");
  const finish = await invoke(genericCallback, { query: { platform: "pinterest", state, code: "fixture-code" } });
  assert.equal(finish.statusCode, 302);
  assert.equal(new URL(finish.location).searchParams.get("pinterest"), "connected");
});

test("boards route lists every page and saves only an account-owned board; non-owner cannot mutate", async (t) => {
  const http = fake(t, { row: storedRow(credentials()) });
  const boards = route("pages/api/channels/pinterest/boards.js");
  const list = await invoke(boards);
  assert.equal(list.statusCode, 200);
  assert.deepEqual(list.body.boards.map((board) => board.id), [boardA.id, boardB.id]);
  assert.equal(list.body.boards[0].name, boardA.name);
  assert.equal(http.calls.filter((call) => call.url.includes("/v5/boards?page_size=100")).length, 2);
  const denied = await invoke(boards, { method: "PATCH", role: "member", body: { boardId: boardB.id } });
  assert.equal(denied.statusCode, 403);
  const invalid = await invoke(boards, { method: "PATCH", body: { boardId: "missing" } });
  assert.equal(invalid.statusCode, 404);
  assert.equal(invalid.body.reasonCode, "invalid_board");
  const save = await invoke(boards, { method: "PATCH", body: { boardId: boardB.id } });
  assert.equal(save.statusCode, 200);
  assert.equal(save.body.selectedBoardId, boardB.id);
  const stored = JSON.parse(decryptToken(http.row.encrypted_credentials, fixture));
  assert.equal(stored.selectedBoardId, boardB.id);
  assert.equal(stored.selectedBoardName, boardB.name);
  assert.equal(stored.accessToken, "fixture-access");
  assert.equal(http.calls.some((call) => call.url.includes("/pins")), false);
});

test("trial/unapproved and app configuration errors use plain guidance and a safe developer fix link", async (t) => {
  const http = fake(t, { env: { PINTEREST_API_ENV: "trial" } });
  const connect = route("pages/api/channels/pinterest/connect.js");
  const boards = route("pages/api/channels/pinterest/boards.js");
  const status = route("pages/api/channels/pinterest/status.js");
  const start = await invoke(connect);
  assert.equal(start.statusCode, 409);
  assert.equal(start.body.reasonCode, "trial");
  assert.equal(start.body.fixUrl, pinterest.APP_REVIEW_URL);
  assert.match(start.body.error, /Trial.*unapproved|Trial.*not been approved/);
  assert.match(start.body.error, /Standard access/);
  assert.equal((await invoke(boards)).body.fixUrl, pinterest.APP_REVIEW_URL);
  assert.equal((await invoke(status)).body.warning.reasonCode, "trial");
  assert.equal(http.calls.some((call) => call.url.includes("api.pinterest.com")), false);

  process.env.PINTEREST_API_ENV = "standard";
  delete process.env.PINTEREST_APP_ID;
  delete process.env.PINTEREST_APP_SECRET;
  const missing = await invoke(connect);
  assert.equal(missing.statusCode, 503);
  assert.equal(missing.body.reasonCode, "app_not_configured");
  assert.equal(missing.body.fixUrl, pinterest.APP_REVIEW_URL);
  assert.equal((await invoke(status)).body.reasonCode, "app_not_configured");
  const denied = pinterest.pinterestProviderError(403, { message: "app is not approved; raw fixture value" }, "fallback", "oauth");
  assert.equal(denied.reasonCode, "trial");
  assert.equal(denied.fixUrl, pinterest.APP_REVIEW_URL);
  assert.equal(denied.message.includes("raw fixture"), false);
});

test("OAuth selection never falls back to the legacy board env; reconnect preserves the picked board", async (t) => {
  const http = fake(t, { env: { PINTEREST_BOARD_ID: "legacy-board" }, row: storedRow(credentials({ selectedBoardId: boardA.id, selectedBoardName: boardA.name })) });
  const resolved = await pinterest.resolvePinterestCredentials(tenant, { env: process.env });
  assert.equal(resolved.boardId, boardA.id);
  assert.equal(resolved.source, "store");
  const connect = route("pages/api/channels/pinterest/connect.js");
  const callbackRoute = route("pages/api/channels/pinterest/callback.js");
  const start = await invoke(connect);
  const state = new URL(start.body.authUrl).searchParams.get("state");
  await invoke(callbackRoute, { query: { state, code: "fixture-code" } });
  const stored = JSON.parse(decryptToken(http.row.encrypted_credentials, fixture));
  assert.equal(stored.selectedBoardId, boardA.id);
  assert.equal(stored.selectedBoardName, boardA.name);
  assert.equal((await pinterest.resolvePinterestCredentials(tenant, { env: process.env })).boardId, boardA.id);
  await pinterest.storePinterestCredentials(tenant, user, credentials(), process.env);
  const noSelection = await pinterest.resolvePinterestCredentials(tenant, { env: process.env });
  assert.equal(noSelection.boardId, null);
  assert.equal(noSelection.source, "store");
});

test("creator routing, demand factory, analytics and connector use the saved tenant board without a board env", async (t) => {
  const oldData = process.env.DATA_DIR;
  const data = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "pinterest-surfaces-"));
  process.env.DATA_DIR = data;
  t.after(() => {
    if (oldData === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = oldData;
    fs.rmSync(data, { recursive: true, force: true });
  });
  const http = fake(t, { env: { PINTEREST_ACCESS_TOKEN: "legacy-token", PINTEREST_BOARD_ID: "987654321", IG_ACCESS_TOKEN: "", FB_ACCESS_TOKEN: "", YOUTUBE_ACCESS_TOKEN: "", SHELFLINE_URL: "", SHELFLINE_KEY: "" }, row: storedRow(credentials({ selectedBoardId: "123456789", selectedBoardName: "Trading Cards" })) });
  const routing = require("../lib/creatorRouting");
  const demand = require("../lib/demandFactory/pinterest");
  const analytics = require("../lib/creatorAnalytics");
  const { PinterestShopConnector } = require("../lib/channels/PinterestShopConnector");
  const connector = new PinterestShopConnector();
  const report = await routing.capabilityReport({ env: process.env, tenantId: tenant, channels: [] });
  assert.equal(report.byCategory["store/social"].sites.find((site) => site.site === "pinterest").mode, "publish-ready");
  const connection = await demand.pinterestConnection(tenant, { env: process.env, fetchImpl: global.fetch });
  assert.equal(connection.boardId, "123456789");
  assert.equal(connection.source, "store");
  assert.equal(demand.pinterestStatus(process.env, connection).connected, true);
  const drafts = demand.buildPinDrafts({ product: { id: "p1", title: "Collector organizer", nicheId: "card-collector", nicheLabel: "Card collector", price: 10 }, env: process.env, connection });
  assert.equal(drafts.every((draft) => draft.posts === false && draft.payloadOk === true), true);
  const gathered = await analytics.gatherAnalytics({ env: process.env, tenantId: tenant, fetchImpl: global.fetch });
  const pin = gathered.rows.find((row) => row.site === "pinterest" && row.postId === "pin-fixture");
  assert.equal(pin.views, 42);
  assert.equal(pin.source, "pinterest-api");
  const live = await connector.getConnectionStatus({ tenantId: tenant, env: process.env, fetchImpl: global.fetch });
  assert.equal(live.status, "connected");
  const product = { title: "Fixture", image_url: "https://img.test/fixture.jpg", url: "https://shop.test/fixture" };
  const dry = await connector.createListing(product, { dryRun: true, tenantId: tenant, env: process.env, fetchImpl: global.fetch });
  assert.equal(dry.payload.board_id, "123456789");
  assert.equal(http.calls.filter((call) => call.url.includes("/v5/pins") && call.method === "POST").length, 0);
  assert.equal(http.calls.find((call) => call.url.includes("/v5/pins")).headers.Authorization, "Bearer fixture-access");
  assert.equal(http.calls.find((call) => call.url.includes("/pinterest_connections")).url.includes(`tenant_id=eq.${tenant}`), true);
  assert.equal(JSON.stringify({ report, connection, live, dry }).includes("legacy-token"), false);

  await pinterest.storePinterestCredentials(tenant, user, credentials(), process.env);
  const noBoard = await demand.pinterestConnection(tenant, { env: process.env, fetchImpl: global.fetch });
  assert.equal(noBoard.boardId, null);
  assert.equal(demand.pinterestStatus(process.env, noBoard).connected, false);
  await assert.rejects(() => connector.createListing(product, { dryRun: true, tenantId: tenant, env: process.env, fetchImpl: global.fetch }), /choose a board/i);
  const noBoardReport = await routing.capabilityReport({ env: process.env, tenantId: tenant, channels: [] });
  assert.equal(noBoardReport.byCategory["store/social"].sites.find((site) => site.site === "pinterest").mode, "package-only");
  assert.equal(http.calls.filter((call) => call.url.includes("/v5/pins") && call.method === "POST").length, 0);
});

test("ads previews honor OAuth versus legacy board and pin execution receives the explicit owner tenant", async (t) => {
  const http = fake(t, { env: { PINTEREST_ACCESS_TOKEN: "legacy-token", PINTEREST_BOARD_ID: "987654321", PINTEREST_ADS_ACCOUNT: "fixture-account", PINTEREST_ADS_TOKEN: "fixture-ads", ADS_AUDIENCES: JSON.stringify({ pinterest: { lookalike: "lookalike", viewers: "viewers", recent: "recent" } }) }, row: storedRow(credentials({ selectedBoardId: "123456789" })) });
  const { compile, execute } = require("../lib/ads/platforms");
  const plan = { platform: "pinterest", ads: [{ ref: "fixture-ad", headline: "Fixture", caption: "Fixture", image: "https://img.test/fixture.jpg", url: "https://shop.test/fixture" }], budget: 5, ref: "fixture", item: { title: "Fixture", sku: "FIXTURE", price: 5 } };
  const login = await pinterest.resolvePinterestCredentials(tenant, { env: process.env });
  const preview = compile(plan, "2026-12-25", process.env, login);
  assert.deepEqual(preview.missing, []);
  assert.equal(JSON.stringify(preview).includes("fixture-access"), false);
  assert.equal(JSON.stringify(preview).includes("legacy-token"), false);
  assert.deepEqual(compile(plan, "2026-12-25", process.env, { accessToken: "fixture-access", boardId: null }).missing, ["board"]);
  assert.deepEqual(compile(plan, "2026-12-25", process.env).missing, []);
  const pin = preview.steps.find((step) => step.path === "pin");
  const ids = await execute("pinterest", { missing: [], steps: [pin] }, () => {}, { ...process.env, PLATFORM_OWNER_TENANT_ID: "wrong-tenant" }, global.fetch, tenant);
  assert.equal(ids.pin0, "pin-fixture");
  const post = http.calls.find((call) => call.url.includes("/v5/pins") && call.method === "POST");
  assert.equal(post.headers.Authorization, "Bearer fixture-access");
  assert.equal(JSON.parse(post.body).board_id, "123456789");
  assert.equal(http.calls.filter((call) => call.url.includes("/pinterest_connections")).every((call) => call.url.includes(`tenant_id=eq.${tenant}`) && !call.url.includes("wrong-tenant")), true);
});

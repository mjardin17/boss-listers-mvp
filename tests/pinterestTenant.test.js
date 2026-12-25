const test = require("node:test");
const assert = require("node:assert/strict");
const pinterest = require("../lib/pinterestTenant");
const { encryptToken } = require("../lib/tokenManager");

const originalFetch = global.fetch;
const response = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

test.afterEach(() => { global.fetch = originalFetch; });

test("Pinterest OAuth URL requests the three sign-in scopes and binds localhost/live redirect URI", () => {
  const local = pinterest.pinterestRedirectUri({ headers: { host: "localhost:3001" } }, {});
  assert.equal(local, "http://localhost:3001/api/channels/pinterest/callback");
  const live = pinterest.pinterestRedirectUri({ headers: { host: "ignored-preview.vercel.app" } }, { NEXT_PUBLIC_BASE_URL: "https://boss-listers-mvp.vercel.app" });
  assert.equal(live, "https://boss-listers-mvp.vercel.app/api/channels/pinterest/callback");
  const url = new URL(pinterest.pinterestAuthorizationUrl({ state: "safe-random-state", redirectUri: local, appId: "public-app-id" }));
  assert.equal(url.origin + url.pathname, "https://www.pinterest.com/oauth/");
  assert.equal(url.searchParams.get("state"), "safe-random-state");
  assert.equal(url.searchParams.get("redirect_uri"), local);
  assert.deepEqual(url.searchParams.get("scope").split(","), [...pinterest.REQUIRED_SCOPES]);
});

test("Pinterest OAuth state is tenant-bound, expiry-checked and atomically consumed once", async () => {
  const env = { SUPABASE_URL: "https://supabase.test", SUPABASE_SERVICE_ROLE_KEY: "service-test" };
  const saved = [];
  let available = true;
  global.fetch = async (url, options = {}) => {
    if (options.method === "POST" && String(url).includes("/oauth_states")) {
      saved.push(JSON.parse(options.body));
      return response([saved.at(-1)]);
    }
    if (options.method === "DELETE" && String(url).includes("/oauth_states?")) {
      const row = available ? { ...saved[0], id: "state-row-1" } : null;
      available = false;
      return response(row ? [row] : []);
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };
  await pinterest.storePinterestState("random-state", {
    userId: "user-a", tenantId: "tenant-a", redirectUri: "http://localhost:3001/api/channels/pinterest/callback", apiEnvironment: "trial",
  }, env);
  assert.equal(saved[0].platform, "pinterest");
  assert.equal(saved[0].tenant_id, "tenant-a");
  assert.equal(saved[0].user_id, "user-a");
  const consumed = await pinterest.consumePinterestState("random-state", env, Date.now());
  assert.equal(consumed.tenant_id, "tenant-a");
  await assert.rejects(() => pinterest.consumePinterestState("random-state", env), /invalid, expired, or already-used/i);
});

test("Pinterest OAuth code exchange uses Basic app auth and refuses missing scopes", async () => {
  const env = { PINTEREST_APP_ID: "app-id", PINTEREST_APP_SECRET: "app-secret" };
  let request;
  global.fetch = async (url, options = {}) => {
    request = { url: String(url), ...options };
    return response({ access_token: "trial-access", refresh_token: "trial-refresh", expires_in: 3600, scope: "boards:read,boards:write,pins:read,user_accounts:read" });
  };
  await assert.rejects(
    () => pinterest.exchangePinterestCode("authorization-code", "http://localhost:3001/api/channels/pinterest/callback", pinterest.pinterestEnvironment("trial"), { env }),
    /did not grant required scopes: pins:write/,
  );
  assert.equal(request.url, "https://api-sandbox.pinterest.com/v5/oauth/token");
  assert.equal(request.headers.Authorization, `Basic ${Buffer.from("app-id:app-secret").toString("base64")}`);
  assert.doesNotMatch(request.body.toString(), /app-secret/);
});

test("Pinterest expiring tenant token refreshes in its saved environment and persists the rotated tokens", async () => {
  const now = Date.now();
  const env = {
    SUPABASE_URL: "https://supabase.test", SUPABASE_SERVICE_ROLE_KEY: "service-test", SECRET_KEY: "test-secret-key",
    PINTEREST_APP_ID: "app-id", PINTEREST_APP_SECRET: "app-secret", PINTEREST_API_ENV: "trial",
  };
  const credentials = { accessToken: "old-access", refreshToken: "old-refresh", expiresAt: now + 30_000, scopes: [...pinterest.REQUIRED_SCOPES], apiEnvironment: "trial", accountIdentifier: "@shop" };
  const row = { id: "connection-id", tenant_id: "tenant-a", connected_by: "user-a", encrypted_credentials: encryptToken(JSON.stringify(credentials), env.SECRET_KEY), account_identifier: "@shop", scopes: pinterest.REQUIRED_SCOPES.join(","), api_environment: "trial" };
  const calls = [];
  global.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    if (String(url).includes("/pinterest_connections?") && options.method === "GET") return response([row]);
    if (String(url) === "https://api-sandbox.pinterest.com/v5/oauth/token") return response({ access_token: "new-access", refresh_token: "new-refresh", expires_in: 3600, refresh_token_expires_in: 5184000 });
    if (String(url).includes("/pinterest_connections?on_conflict=tenant_id") && options.method === "POST") return response([JSON.parse(options.body)]);
    throw new Error(`Unexpected fetch: ${url}`);
  };
  const fresh = await pinterest.refreshPinterestCredentialsIfNeeded("tenant-a", { env, now, fetchImpl: global.fetch });
  assert.equal(fresh.accessToken, "new-access");
  assert.equal(fresh.refreshToken, "new-refresh");
  assert.equal(fresh.apiEnvironment, "trial");
  assert.equal(calls[1].url, "https://api-sandbox.pinterest.com/v5/oauth/token");
  assert.equal(calls[1].options.headers.Authorization, `Basic ${Buffer.from("app-id:app-secret").toString("base64")}`);
  assert.match(calls[1].options.body.toString(), /grant_type=refresh_token/);
  assert.equal(calls[2].options.headers.Prefer, "resolution=merge-duplicates,return=representation");
});

test("Pinterest refuses a sandbox token after the single environment switch to Standard", async () => {
  const env = { SUPABASE_URL: "https://supabase.test", SUPABASE_SERVICE_ROLE_KEY: "service-test", SECRET_KEY: "test-secret-key", PINTEREST_API_ENV: "standard" };
  const stored = { accessToken: "trial", refreshToken: "refresh", expiresAt: Date.now() + 3600_000, scopes: pinterest.REQUIRED_SCOPES, apiEnvironment: "trial" };
  const row = { id: "row", tenant_id: "tenant-a", connected_by: "user-a", encrypted_credentials: encryptToken(JSON.stringify(stored), env.SECRET_KEY), account_identifier: "@shop", scopes: pinterest.REQUIRED_SCOPES.join(","), api_environment: "trial" };
  global.fetch = async () => response([row]);
  await assert.rejects(() => pinterest.refreshPinterestCredentialsIfNeeded("tenant-a", { env }), /reconnect Pinterest to issue a matching token/i);
});

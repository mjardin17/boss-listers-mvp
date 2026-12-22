const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { isSafeSameSiteRedirect, safeRedirect } = require("../lib/safeRedirect");

const ROOT = path.join(__dirname, "..");

function setupAuth(session, responses = []) {
  const values = new Map(session ? [["boss_auth_session", JSON.stringify(session)]] : []);
  global.localStorage = {
    getItem: (key) => values.get(key) || null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
  };
  global.window = { location: { pathname: "/card-brain", href: "/card-brain" } };
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://project.supabase.co";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon";
  const calls = [];
  global.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    const next = responses.shift();
    if (!next) throw new Error(`Unexpected fetch ${url}`);
    return { ok: next.status < 400, status: next.status, json: async () => next.body };
  };
  delete require.cache[require.resolve("../lib/clientAuth")];
  return { auth: require("../lib/clientAuth"), calls, values };
}

test("Card Brain obtains the Boss Listers token and renews an expired saved session", async () => {
  const { auth, calls, values } = setupAuth(
    { accessToken: "expired", refreshToken: "refresh-old", expiresAt: 1, email: "josh@example.com" },
    [{ status: 200, body: { access_token: "fresh", refresh_token: "refresh-new", expires_in: 3600 } }],
  );
  const session = await auth.getValidSession("/card-brain");
  assert.equal(session.accessToken, "fresh");
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /grant_type=refresh_token$/);
  assert.deepEqual(JSON.parse(values.get("boss_auth_session")), {
    accessToken: "fresh", refreshToken: "refresh-new", expiresAt: 3600 + Math.floor(Date.now() / 1000), email: "josh@example.com",
  });
  const page = fs.readFileSync(path.join(ROOT, "app/card-brain/page.tsx"), "utf8");
  assert.match(page, /getValidSession\("\/card-brain"\)/);
  assert.match(page, /authedFetch\(/);
});

test("Card Brain authenticated fetch sends the Boss Listers bearer token", async () => {
  const { auth, calls } = setupAuth({ accessToken: "boss-token", refreshToken: "r1" }, [{ status: 200, body: { ok: true } }]);
  const response = await auth.authedFetch("/api/card-brain/batches");
  assert.equal(response.status, 200);
  assert.equal(calls[0].options.headers.Authorization, "Bearer boss-token");
});

test("unauthenticated required session redirects to login with a return path", () => {
  const { auth } = setupAuth(null);
  assert.equal(auth.requireSession("/card-brain"), null);
  assert.equal(global.window.location.href, "/login?redirect=%2Fcard-brain");
});

test("login accepts only safe same-site redirect paths", () => {
  for (const safe of ["/card-brain", "/reports?tab=recent", "/card-brain#upload"]) {
    assert.equal(isSafeSameSiteRedirect(safe), true, safe);
    assert.equal(safeRedirect(safe), safe);
  }
  for (const unsafe of ["https://evil.example/", "//evil.example", "/\\evil.example", "/%2f%2fevil.example", "/%5cevil.example", "javascript:alert(1)", "capture"]) {
    assert.equal(isSafeSameSiteRedirect(unsafe), false, unsafe);
    assert.equal(safeRedirect(unsafe), "/capture");
  }
  const login = fs.readFileSync(path.join(ROOT, "pages/login.js"), "utf8");
  assert.match(login, /params\.get\("redirect"\)/);
  assert.match(login, /safeRedirect\(destination, "\/capture"\)/);
});

test("no application source calls Supabase anonymous sign-in", () => {
  const roots = ["app", "pages", "components", "lib"];
  const files = roots.flatMap((rel) => {
    const dir = path.join(ROOT, rel);
    const walk = (at) => fs.readdirSync(at, { withFileTypes: true }).flatMap((entry) => {
      const full = path.join(at, entry.name);
      return entry.isDirectory() ? walk(full) : /\.(?:[jt]sx?)$/.test(entry.name) ? [full] : [];
    });
    return walk(dir);
  });
  const offenders = files.filter((file) => /\.signInAnonymously\s*\(/.test(fs.readFileSync(file, "utf8")));
  assert.deepEqual(offenders, []);
});

test("App Router session middleware resolves the same Boss Listers bearer token", async () => {
  process.env.SUPABASE_URL = "https://project.supabase.co";
  process.env.SUPABASE_ANON_KEY = "anon";
  const authHeaders = [];
  global.fetch = async (url, options = {}) => {
    authHeaders.push(options.headers?.Authorization);
    if (String(url).endsWith("/auth/v1/user")) {
      return { ok: true, json: async () => ({ id: "user-1", email: "josh@example.com" }) };
    }
    return { ok: true, json: async () => [{ tenant_id: "tenant-1", role: "owner" }] };
  };
  delete require.cache[require.resolve("../lib/requireSessionApp")];
  const { sessionFromRequest } = require("../lib/requireSessionApp");
  const result = await sessionFromRequest(new Request("https://local.test/api/card-brain/batches", {
    headers: { Authorization: "Bearer boss-token" },
  }));
  assert.equal(result.session.accessToken, "boss-token");
  assert.equal(result.session.tenantId, "tenant-1");
  assert.deepEqual(authHeaders, ["Bearer boss-token", "Bearer boss-token"]);
});

test("Card Brain App Router handlers are guarded by bearer-token session middleware", () => {
  const dir = path.join(ROOT, "app/api/card-brain");
  const routes = [];
  const walk = (at) => fs.readdirSync(at, { withFileTypes: true }).forEach((entry) => {
    const full = path.join(at, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (/^route\.(?:js|ts)$/.test(entry.name)) routes.push(full);
  });
  walk(dir);
  assert.ok(routes.length > 0);
  for (const file of routes) assert.match(fs.readFileSync(file, "utf8"), /withSession\(/, file);
  const middleware = fs.readFileSync(path.join(ROOT, "lib/requireSessionApp.js"), "utf8");
  assert.match(middleware, /headers\.get\("authorization"\)/);
  assert.match(middleware, /header\.slice\(7\)/);
});

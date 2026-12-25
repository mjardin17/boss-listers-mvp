"use strict";
// Key Keeper Step 5: one Connections screen. Pasted keys (Bonanza,
// Facebook Page) are tested with ONE cheap read-only call, then saved into
// the existing encrypted credential store (lib/tokenManager.js). All HTTP
// is fake: site replies are fixtures and Supabase REST is an in-memory
// fake behind the real encryptor. Nothing posts to a real site.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const ts = require("typescript");
const { loadTsModule } = require("./helpers/load-ts");

const { decryptToken } = require("../lib/tokenManager");
const {
  saveAndTestSiteKey, getSiteKeyStatus, listSiteKeyStatuses, retestSiteKey,
  sanitizeKeyValues, platformKeyForSite, isKeysitePlatform,
} = require("../lib/connectionKeyVault");
const { KEY_SITES, getKeySite, last4, actionKindForRow, storageTextForRow } = require("../lib/connectionKeySites");
const { keyHealth, getConnectionHealth } = require("../lib/connectionKeeper");
const { buildConnectionsRows } = require("../lib/buddy/accounts");
const tools = loadTsModule("lib/buddy/tools.ts");

const NOW = Date.parse("2026-12-25T10:00:00.000Z");
const ENV = {
  SUPABASE_URL: "https://db.example.test",
  SUPABASE_SERVICE_ROLE_KEY: "fixture-service",
  SECRET_KEY: "fixture-encryption-key-for-step5",
};
const USER = "owner-user";
const GOOD_FB_TOKEN = "fixture-page-token-wxyz9876";
const BAD_FB_TOKEN = "fixture-bad-token-0000";
const GOOD_DEV = "fixture-dev-id-1111";
const GOOD_CERT = "fixture-cert-secret-2222";
const GOOD_ACCESS = "fixture-seller-token-3333";

const json = (data, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => data,
  text: async () => JSON.stringify(data),
});

// In-memory Supabase REST fake for social_media_credentials, behind the
// REAL tokenManager encryption.
function fakeVaultFetch(rows) {
  return async (url, options = {}) => {
    const text = String(url);
    if (!text.includes("/rest/v1/social_media_credentials")) throw new Error(`unexpected vault URL ${text}`);
    const method = options.method || "GET";
    const urlPlatform = decodeURIComponent(/platform=eq\.([^&]+)/.exec(text)?.[1] || "");
    if (method === "GET" || method === "get") {
      const row = rows.get(urlPlatform);
      return json(row ? [row] : []);
    }
    const body = JSON.parse(options.body);
    rows.set(body.platform || urlPlatform, body);
    return json([body]);
  };
}

// Fake site HTTP. Throws on anything unexpected, records every call.
function fakeSiteFetch({ facebook = "good", bonanza = "good" } = {}) {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    const text = String(url);
    calls.push({ url: text, method: options.method || "GET", headers: options.headers || {}, body: options.body || null });
    if (text.startsWith("https://graph.facebook.com/")) {
      assert.equal(options.method || "GET", "GET", "Facebook check must be a read-only GET");
      if (facebook === "network") throw new Error("socket hang up");
      const auth = String(options.headers.Authorization || "");
      if (facebook === "good" && auth === `Bearer ${GOOD_FB_TOKEN}`) {
        return json({ id: "123456789", name: "Fixture Page" });
      }
      return json({ error: { code: 190, message: "Invalid OAuth access token." } }, 401);
    }
    if (text === "https://api.bonanza.com/api_requests/standard_request") {
      assert.equal(options.method, "POST");
      const body = JSON.parse(options.body);
      assert.deepEqual(Object.keys(body), ["getCategoriesRequest"], "Bonanza check must be the read-only getCategories call");
      if (bonanza === "network") throw new Error("fetch failed");
      if (bonanza === "good" && options.headers["X-BONANZLE-API-DEV-NAME"] === GOOD_DEV) {
        return json({ ack: "Success", getCategoriesResponse: { categoryArray: [{ categoryId: 1 }] } });
      }
      return json({ ack: "Failure", errorMessage: "bad dev name" }, 403);
    }
    throw new Error(`unexpected site URL ${text}`);
  };
  return { calls, fetchImpl };
}

async function withVault(rows, fn) {
  const original = global.fetch;
  global.fetch = fakeVaultFetch(rows);
  try {
    return await fn();
  } finally {
    global.fetch = original;
  }
}

test("site definitions: paste-key sites carry plain storage words and no values", () => {
  assert.deepEqual(KEY_SITES.map((s) => s.id), ["bonanza", "facebook"]);
  for (const site of KEY_SITES) {
    assert.match(site.storageText, /secure vault/);
    assert.match(site.storageText, /never in \.env/);
    assert.ok(site.fields.length >= 2);
  }
  assert.equal(getKeySite("BONANZA").label, "Bonanza");
  assert.equal(last4("fixture-page-token-wxyz9876"), "9876");
  assert.equal(last4("ab"), "••••");
  assert.equal(actionKindForRow("bonanza"), "add_key");
  assert.equal(actionKindForRow("facebook"), "add_key");
  assert.equal(actionKindForRow("whatnot"), "add_key");
  assert.equal(actionKindForRow("ebay"), "reconnect");
  assert.equal(actionKindForRow("social-tiktok"), "reconnect");
  assert.equal(actionKindForRow("etsy"), "none");
  assert.match(storageTextForRow("ebay"), /secure vault/);
  assert.match(storageTextForRow("whatnot"), /never shown again/);
});

test("sanitize: missing, spaced, or oversized pasted values get plain errors and no site call", async () => {
  const site = getKeySite("bonanza");
  assert.deepEqual(sanitizeKeyValues(site, { devId: GOOD_DEV }).errors, ["Paste the Cert ID first."]);
  assert.match(sanitizeKeyValues(site, { devId: GOOD_DEV, certId: "has spaces in it" }).errors[0], /no spaces/);
  assert.match(sanitizeKeyValues(site, { devId: "x".repeat(3000), certId: GOOD_CERT }).errors[0], /too long/);

  const rows = new Map();
  const { calls, fetchImpl } = fakeSiteFetch();
  await withVault(rows, async () => {
    const bad = await saveAndTestSiteKey({ env: ENV, userId: USER, siteId: "bonanza", values: { devId: GOOD_DEV }, fetchImpl, now: NOW });
    assert.equal(bad.ok, false);
    assert.equal(bad.error, "Paste the Cert ID first.");
    const unknown = await saveAndTestSiteKey({ env: ENV, userId: USER, siteId: "ebay", values: {}, fetchImpl, now: NOW });
    assert.match(unknown.error, /does not take a pasted key/);
  });
  assert.equal(calls.length, 0, "validation failures must not call any site");
  assert.equal(rows.size, 0);
});

test("Facebook: good Page token is tested read-only, saved encrypted, and only last 4 shown", async () => {
  const rows = new Map();
  const { calls, fetchImpl } = fakeSiteFetch({ facebook: "good" });
  const result = await withVault(rows, () =>
    saveAndTestSiteKey({
      env: ENV, userId: USER, siteId: "facebook",
      values: { pageAccessToken: GOOD_FB_TOKEN, pageId: "123456789" },
      fetchImpl, now: NOW,
    }));
  assert.equal(result.ok, true);
  assert.equal(result.status, "working");
  assert.equal(result.last4, "9876");
  assert.match(result.detail, /Fixture Page/);
  assert.equal(JSON.stringify(result).includes(GOOD_FB_TOKEN), false, "result must never echo the key");
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /graph\.facebook\.com\/v25\.0\/123456789\?fields=id,name/);

  const stored = rows.get(platformKeyForSite("facebook"));
  assert.ok(stored, "key must be saved");
  assert.equal(JSON.stringify(stored).includes(GOOD_FB_TOKEN), false, "stored row must be ciphertext only");
  const decrypted = JSON.parse(decryptToken(stored.encrypted_credentials, ENV.SECRET_KEY));
  assert.equal(decrypted.additionalData.fields.pageAccessToken, GOOD_FB_TOKEN);
  assert.equal(decrypted.additionalData.keysite, true);

  const status = await withVault(rows, () => getSiteKeyStatus({ env: ENV, userId: USER, siteId: "facebook" }));
  assert.equal(status.status, "working");
  assert.equal(status.configured, true);
  assert.equal(status.source, "secure vault");
  assert.equal(status.last4, "9876");
  assert.equal(JSON.stringify(status).includes(GOOD_FB_TOKEN), false);
  assert.deepEqual(status.fields.map((f) => f.key), ["pageAccessToken", "pageId"]);
});

test("Facebook: rejected token and network trouble say why, and neither saves the key", async () => {
  const rows = new Map();
  await withVault(rows, async () => {
    const rejected = await saveAndTestSiteKey({
      env: ENV, userId: USER, siteId: "facebook",
      values: { pageAccessToken: BAD_FB_TOKEN, pageId: "123456789" },
      fetchImpl: fakeSiteFetch({ facebook: "bad" }).fetchImpl, now: NOW,
    });
    assert.equal(rejected.ok, false);
    assert.match(rejected.error, /did not accept/);
    assert.equal(JSON.stringify(rejected).includes(BAD_FB_TOKEN), false);

    const offline = await saveAndTestSiteKey({
      env: ENV, userId: USER, siteId: "facebook",
      values: { pageAccessToken: GOOD_FB_TOKEN, pageId: "123456789" },
      fetchImpl: fakeSiteFetch({ facebook: "network" }).fetchImpl, now: NOW,
    });
    assert.equal(offline.ok, false);
    assert.equal(offline.retryable, true);
    assert.match(offline.error, /could not be reached just now/);
  });
  assert.equal(rows.size, 0, "a key that does not check out must not be saved");
});

test("Bonanza: developer keys are proven with one read-only getCategories call, then saved encrypted", async () => {
  const rows = new Map();
  const { calls, fetchImpl } = fakeSiteFetch({ bonanza: "good" });
  const result = await withVault(rows, () =>
    saveAndTestSiteKey({
      env: ENV, userId: USER, siteId: "bonanza",
      values: { devId: GOOD_DEV, certId: GOOD_CERT, accessToken: GOOD_ACCESS },
      fetchImpl, now: NOW,
    }));
  assert.equal(result.ok, true);
  assert.equal(result.status, "working");
  assert.equal(result.last4, "2222");
  assert.equal(calls.length, 1);
  assert.equal(JSON.stringify(calls[0].body).includes(GOOD_CERT), false, "the read-only check must not send the cert");
  assert.equal(JSON.stringify(calls[0].body).includes(GOOD_ACCESS), false);
  const blob = JSON.stringify(result);
  assert.equal(blob.includes(GOOD_CERT) || blob.includes(GOOD_ACCESS) || blob.includes(GOOD_DEV), false, "result must never echo pasted values");

  const stored = rows.get(platformKeyForSite("bonanza"));
  assert.ok(stored);
  assert.equal(JSON.stringify(stored).includes(GOOD_CERT), false, "stored row must be ciphertext only");
  const decrypted = JSON.parse(decryptToken(stored.encrypted_credentials, ENV.SECRET_KEY));
  assert.deepEqual(decrypted.additionalData.fields, { devId: GOOD_DEV, certId: GOOD_CERT, accessToken: GOOD_ACCESS });

  const rejected = await withVault(new Map(), () =>
    saveAndTestSiteKey({
      env: ENV, userId: USER, siteId: "bonanza",
      values: { devId: "fixture-dev-bad", certId: GOOD_CERT },
      fetchImpl: fakeSiteFetch({ bonanza: "bad" }).fetchImpl, now: NOW,
    }));
  assert.equal(rejected.ok, false);
  assert.match(rejected.error, /did not accept/);
});

test("Bonanza without a seller token still saves, and says plainly what step is left", async () => {
  const rows = new Map();
  const result = await withVault(rows, () =>
    saveAndTestSiteKey({
      env: ENV, userId: USER, siteId: "bonanza",
      values: { devId: GOOD_DEV, certId: GOOD_CERT },
      fetchImpl: fakeSiteFetch({ bonanza: "good" }).fetchImpl, now: NOW,
    }));
  assert.equal(result.ok, true);
  assert.match(result.detail, /paste the seller access token/i);
});

test("retest re-runs the read-only check on the saved key and updates the row honestly", async () => {
  const rows = new Map();
  await withVault(rows, async () => {
    await saveAndTestSiteKey({
      env: ENV, userId: USER, siteId: "facebook",
      values: { pageAccessToken: GOOD_FB_TOKEN, pageId: "123456789" },
      fetchImpl: fakeSiteFetch({ facebook: "good" }).fetchImpl, now: NOW,
    });
    const broken = await retestSiteKey({
      env: ENV, userId: USER, siteId: "facebook",
      fetchImpl: fakeSiteFetch({ facebook: "bad" }).fetchImpl, now: NOW + 1000,
    });
    assert.equal(broken.ok, false);
    assert.match(broken.error, /did not accept/);
    let status = await getSiteKeyStatus({ env: ENV, userId: USER, siteId: "facebook" });
    assert.equal(status.configured, true);
    assert.equal(status.status, "needs_signin");

    const fixed = await retestSiteKey({
      env: ENV, userId: USER, siteId: "facebook",
      fetchImpl: fakeSiteFetch({ facebook: "good" }).fetchImpl, now: NOW + 2000,
    });
    assert.equal(fixed.ok, true);
    status = await getSiteKeyStatus({ env: ENV, userId: USER, siteId: "facebook" });
    assert.equal(status.status, "working");

    const missing = await retestSiteKey({ env: ENV, userId: USER, siteId: "bonanza", fetchImpl: fakeSiteFetch().fetchImpl, now: NOW });
    assert.match(missing.error, /No key saved yet/);
  });
});

test("listSiteKeyStatuses reports env-saved keys honestly without vault values", async () => {
  const statuses = await withVault(new Map(), () =>
    listSiteKeyStatuses({ env: { ...ENV, BONANZA_DEV_ID: "env-dev", BONANZA_CERT_ID: "env-cert" }, userId: USER }));
  const bonanza = statuses.find((s) => s.id === "bonanza");
  assert.equal(bonanza.configured, true);
  assert.equal(bonanza.source, "server settings");
  assert.equal(bonanza.last4, null);
  assert.match(bonanza.detail, /Add key/);
  const facebook = statuses.find((s) => s.id === "facebook");
  assert.equal(facebook.status, "needs_signin");
  assert.match(facebook.detail, /No key saved yet/);
});

test("keeper: missing paste-keys point to Add key (never .env), and vault keys count as configured", async () => {
  const checks = keyHealth({});
  const bonanza = checks.find((c) => c.id === "bonanza");
  assert.match(bonanza.detail, /Add key on the Connections screen/);
  assert.match(bonanza.detail, /no \.env editing/);
  const facebook = checks.find((c) => c.id === "facebook");
  assert.match(facebook.detail, /Add key on the Connections screen/);

  const rows = new Map();
  await withVault(rows, async () => {
    await saveAndTestSiteKey({
      env: ENV, userId: USER, siteId: "bonanza",
      values: { devId: GOOD_DEV, certId: GOOD_CERT },
      fetchImpl: fakeSiteFetch({ bonanza: "good" }).fetchImpl, now: NOW,
    });
    const health = await getConnectionHealth(null, { ...ENV, PLATFORM_OWNER_TENANT_ID: "someone-else" }, USER, { persist: false });
    const saved = health.checks.find((c) => c.id === "bonanza");
    assert.equal(saved.status, "ok");
    assert.match(saved.detail, /secure vault \(ends 2222\)/);
    assert.equal(health.checks.some((c) => String(c.id).includes("keysite")), false, "keysite rows must never become social checks");
  });
  assert.equal(isKeysitePlatform("keysite-bonanza"), true);
  assert.equal(isKeysitePlatform("twitter"), false);
});

test("Buddy rows: every site says where its key is stored; paste-key sites show Add key state", () => {
  const { rows: plain } = buildConnectionsRows({ health: { checks: [] }, proof: { lastPosts: {}, tokenExpiry: {} } });
  assert.equal(plain.length, 16);
  for (const row of plain) {
    assert.ok(row.storageText, `${row.id} must say where its key is stored`);
    assert.ok(["add_key", "reconnect", "none"].includes(row.actionKind), `${row.id} must name its one button`);
  }
  const bonanza = plain.find((r) => r.id === "bonanza");
  assert.equal(bonanza.status, "needs_one_tap");
  assert.equal(bonanza.actionKind, "add_key");
  assert.match(bonanza.detail, /Add key/);
  assert.match(bonanza.detail, /Nothing goes in \.env files/);

  const { rows: saved } = buildConnectionsRows({
    health: { checks: [] },
    proof: { lastPosts: { bonanza: { postedAt: "2026-12-20T00:00:00.000Z", url: null, kind: "listing" } }, tokenExpiry: {} },
    keyVault: {
      bonanza: { configured: true, status: "working", last4: "2222", testedAt: new Date(NOW).toISOString(), detail: "Bonanza accepted the Developer ID." },
      facebook: { configured: true, status: "needs_signin", last4: "9876", testedAt: null, detail: "The saved key did not pass its last check. Tap Add key to paste it again." },
    },
  });
  const savedBonanza = saved.find((r) => r.id === "bonanza");
  assert.equal(savedBonanza.status, "working");
  assert.equal(savedBonanza.last4, "2222");
  assert.deepEqual(savedBonanza.lastPost.postedAt, "2026-12-20T00:00:00.000Z");
  const savedFacebook = saved.find((r) => r.id === "facebook");
  assert.equal(savedFacebook.status, "needs_one_tap");
  assert.equal(savedFacebook.actionKind, "add_key");
  assert.equal(saved.find((r) => r.id === "etsy").actionKind, "none");
  assert.equal(JSON.stringify(saved).includes(GOOD_CERT), false);
});

function routeWith(stubs = {}) {
  const filename = path.resolve(__dirname, "../pages/api/buddy/connection-keys.js");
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

function fakeResponse() {
  return { code: null, body: null, headers: {}, status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; }, setHeader(key, value) { this.headers[key] = value; return this; } };
}

const ROUTE_VAULT_ID = "../../../lib/connectionKeyVault";
const ROUTE_SESSION_ID = "../../../lib/requireSession";

test("route: GET lists saved key status for the signed-in user and never values", async () => {
  const seen = [];
  const handler = routeWith({
    [ROUTE_SESSION_ID]: {
      requireSession: async () => ({ userId: USER }),
      requireOwnerSession: async () => ({ userId: USER }),
    },
    [ROUTE_VAULT_ID]: {
      listSiteKeyStatuses: async (opts) => { seen.push(opts); return [{ id: "bonanza", status: "working", last4: "2222" }]; },
      saveAndTestSiteKey: async () => { throw new Error("must not save on GET"); },
      retestSiteKey: async () => { throw new Error("must not retest on GET"); },
    },
  });
  const res = fakeResponse();
  await handler({ method: "GET", query: {} }, res);
  assert.equal(res.code, 200);
  assert.equal(res.body.ok, true);
  assert.equal(seen[0].userId, USER);

  const denied = fakeResponse();
  await handler({ method: "DELETE", query: {} }, denied);
  assert.equal(denied.code, 405);
});

test("route: POST is owner-only, tests+saves via the vault, and validation is a 400", async () => {
  const calls = [];
  const vault = {
    listSiteKeyStatuses: async () => [],
    saveAndTestSiteKey: async (opts) => {
      calls.push(["save", opts.siteId, opts.userId]);
      if (opts.values?.certId === "bad") return { ok: false, status: "needs_signin", error: "Bonanza did not accept those keys." };
      if (!opts.values?.certId) return { ok: false, status: "needs_signin", error: "Paste the Cert ID first.", errors: ["Paste the Cert ID first."] };
      return { ok: true, status: "working", siteId: opts.siteId, last4: "2222" };
    },
    retestSiteKey: async (opts) => { calls.push(["retest", opts.siteId, opts.userId]); return { ok: true, status: "working", siteId: opts.siteId, last4: "2222" }; },
  };
  const owner = routeWith({
    [ROUTE_SESSION_ID]: {
      requireSession: async () => ({ userId: USER }),
      requireOwnerSession: async () => ({ userId: USER }),
    },
    [ROUTE_VAULT_ID]: vault,
  });

  let res = fakeResponse();
  await owner({ method: "POST", body: { siteId: "bonanza", values: { devId: GOOD_DEV, certId: GOOD_CERT } } }, res);
  assert.equal(res.code, 200);
  assert.equal(res.body.ok, true);
  assert.equal(JSON.stringify(res.body).includes(GOOD_CERT), false);

  res = fakeResponse();
  await owner({ method: "POST", body: { siteId: "bonanza", values: { devId: GOOD_DEV, certId: "bad" } } }, res);
  assert.equal(res.code, 200);
  assert.match(res.body.error, /did not accept/);

  res = fakeResponse();
  await owner({ method: "POST", body: { siteId: "bonanza", values: { devId: GOOD_DEV } } }, res);
  assert.equal(res.code, 400);
  assert.match(res.body.error, /Paste the Cert ID/);

  res = fakeResponse();
  await owner({ method: "POST", body: { siteId: "bonanza", action: "retest" } }, res);
  assert.equal(res.body.ok, true);
  assert.deepEqual(calls.at(-1), ["retest", "bonanza", USER]);

  const deniedOwner = routeWith({
    [ROUTE_SESSION_ID]: {
      requireSession: async () => ({ userId: USER }),
      requireOwnerSession: async (req2, res2) => { res2.status(403).json({ ok: false, error: "owner only" }); return null; },
    },
    [ROUTE_VAULT_ID]: vault,
  });
  const before = calls.length;
  res = fakeResponse();
  await deniedOwner({ method: "POST", body: { siteId: "bonanza", values: { devId: GOOD_DEV, certId: GOOD_CERT } } }, res);
  assert.equal(res.code, 403);
  assert.equal(calls.length, before, "non-owner must never reach save/test");
});

test("Buddy connection_keys: status/add/test are plain, secret-free, and owner-gated for test", async () => {
  const deps = {
    loadConnectionKeyStatuses: async () => ([
      { id: "bonanza", label: "Bonanza", status: "working", configured: true, last4: "2222", testedAt: new Date(NOW).toISOString(), detail: "Bonanza accepted the Developer ID.", storageText: "Saved encrypted in Boss Listers' secure vault.", fields: [{ key: "devId", label: "Developer ID", required: true }], accessToken: "fixture-must-never-survive" },
      { id: "facebook", label: "Facebook Marketplace", status: "needs_signin", configured: false, last4: null, testedAt: null, detail: "No key saved yet — tap Add key and paste it once.", storageText: "Saved encrypted in Boss Listers' secure vault.", fields: [] },
    ]),
    retestConnectionKey: async (siteId) => ({ ok: true, status: "working", siteId, last4: "2222", testedAt: new Date(NOW).toISOString(), detail: "Bonanza accepted the Developer ID.", storageText: "Saved encrypted in Boss Listers' secure vault." }),
  };

  const status = await tools.runTool("connection_keys", { action: "status" }, deps);
  assert.equal(status.result.ok, true);
  assert.equal(status.result.sites.length, 2);
  assert.equal(status.result.sites[0].actionKind, "add_key");
  const statusJson = JSON.stringify(status);
  assert.equal(statusJson.includes("fixture-must-never-survive"), false, "Buddy output must strip key-shaped fields");
  assert.equal(statusJson.includes(GOOD_CERT), false);
  assert.match(statusJson, /secure vault/);

  const add = await tools.runTool("connection_keys", { action: "add", site: "Bonanza" }, deps);
  assert.match(add.result.step, /Add key/);
  assert.match(add.result.step, /Never paste a key in chat/);

  const tested = await tools.runTool("connection_keys", { action: "test", site: "bonanza" }, deps);
  assert.equal(tested.result.ok, true);
  assert.equal(tested.result.last4, "2222");

  const notOwner = await tools.runTool("connection_keys", { action: "test", site: "bonanza" }, { retestConnectionKey: null });
  assert.match(notOwner.result.error, /owner/);

  const secretInChat = await tools.runTool("connection_keys", { action: "status", accessToken: "fixture-secret-value" }, deps);
  assert.match(secretInChat.result.error, /human step/i);

  const unknown = await tools.runTool("connection_keys", { action: "status", site: "ebay" }, deps);
  assert.match(unknown.result.error, /paste-key site/i);

  assert.ok(tools.BUDDY_TOOL_NAMES.includes("connection_keys"));
  assert.deepEqual(tools.BUDDY_TOOL_ROUTES.connection_keys, ["/api/buddy/connection-keys"]);
});

test("route source: no .env writes, no key logging, owner guard on POST", () => {
  const source = fs.readFileSync(path.resolve(__dirname, "../pages/api/buddy/connection-keys.js"), "utf8");
  assert.match(source, /requireOwnerSession/);
  assert.equal(source.includes("upsertEnvLocal"), false);
  assert.equal(source.includes(".env.local"), false);
  assert.doesNotMatch(source, /console\.(log|error)\([^)]*(values|token|secret)/i);
});

test("Connections page: one screen, plain statuses, Add key forms, storage words, last-post proof", () => {
  const page = fs.readFileSync(path.resolve(__dirname, "../pages/connected-accounts.js"), "utf8");
  // Same page, still titled Connections — no second screen.
  assert.match(page, /<h1>Connections<\/h1>/);
  // Plain statuses exactly as Josh asked.
  assert.match(page, /label: "Working"/);
  assert.match(page, /label: "Needs sign-in"/);
  assert.match(page, /label: "Not used"/);
  assert.equal(page.includes("Needs one tap"), false);
  assert.equal(page.includes("needs one tap"), false);
  // One primary button per row kind.
  assert.match(page, /"Add key"/);
  assert.match(page, /"Reconnect"/);
  assert.match(page, /actionKindForRow\(id\) === "add_key"/);
  assert.match(page, /actionKindForRow\(id\) === "reconnect"/);
  // Add key opens the small paste form wired to the vault route; values are
  // password fields cleared after the answer (see handleSaveKey).
  assert.match(page, /Save key and test/);
  assert.match(page, /\/api\/buddy\/connection-keys/);
  assert.match(page, /field\.secret \? "password" : "text"/);
  assert.match(page, /clearValues\(\)/);
  // Every row says where its key is stored, in the shared plain words.
  assert.match(page, /Where the key lives:/);
  assert.match(page, /storageTextForRow\(id\)/);
  // Last REAL post/listing proof with date is still on every used row.
  assert.match(page, /Last real/);
  assert.match(page, /formatProofDate\(proof\.postedAt\)/);
  // No .env instructions for Josh anywhere on the screen.
  assert.equal(page.includes("BONANZA_DEV_ID"), false);
  assert.equal(page.includes("FB_ACCESS_TOKEN"), false);
  assert.equal(page.includes("pasted directly into .env.local"), false);
  assert.equal(page.includes("pasted into .env.local"), false);
  assert.match(page, /never edits \.env|No \.env files to edit/);
});

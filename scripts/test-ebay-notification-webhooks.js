"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const { Readable } = require("node:stream");
const { createAccountDeletionHandler } = require("../lib/ebayAccountDeletion");
const {
  verifyEbayNotification, fetchEbayPublicKey, clearEbayNotificationCaches,
  generateChallengeResponse, readRawBody, PayloadTooLargeError,
} = require("../lib/ebayNotificationSignature");

const ENV = {
  EBAY_DELETION_VERIFICATION_TOKEN: "test-verification-token",
  SUPABASE_URL: "https://db.example.test",
  SUPABASE_SERVICE_ROLE_KEY: "test-only-service-key",
  EBAY_CLIENT_ID: "test-client-id",
  EBAY_CLIENT_SECRET: "test-client-secret",
  EBAY_ENVIRONMENT: "production",
  NEXT_PUBLIC_APP_URL: "https://fixed.example.test",
};
const pair = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const otherPair = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const key1 = pair.publicKey.export({ type: "spki", format: "pem" }).toString();
const key2 = otherPair.publicKey.export({ type: "spki", format: "pem" }).toString();
const kid = "9936261a-7d7b-4621-a0f1-96ccb428af49";
const payload = (username = "seller-one", userId = "immutable-user-id") => ({
  metadata: { topic: "MARKETPLACE_ACCOUNT_DELETION", schemaVersion: "1.0" },
  notification: { notificationId: "test-notification-id", data: { username, userId, eiasToken: "opaque-test-value" } },
});
function signed(raw, privateKey = pair.privateKey, digest = "SHA256", keyId = kid) {
  const signature = crypto.sign(digest.toLowerCase(), raw, privateKey).toString("base64");
  return Buffer.from(JSON.stringify({ alg: "ecdsa", kid: keyId, signature, digest })).toString("base64");
}
function request(raw, signature, method = "POST", query = {}) {
  const req = Readable.from(method === "POST" ? [raw] : []);
  req.method = method;
  req.headers = { host: "attacker-controlled.invalid", ...(signature ? { "x-ebay-signature": signature } : {}) };
  req.query = query;
  return req;
}
function response() {
  return {
    statusCode: 200, headers: {}, body: undefined, ended: false,
    setHeader(name, value) { this.headers[name.toLowerCase()] = value; return this; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
    end() { this.ended = true; return this; },
  };
}
function makeDb(rows, { fail = false } = {}) {
  const calls = [];
  const db = { from(table) {
    assert.equal(table, "tenant_marketplace_connections");
    const filters = [];
    const query = {
      delete() { calls.push({ operation: "delete" }); return this; },
      eq(column, value) { filters.push([column, value]); calls.push({ operation: "filter", column, value }); return this; },
      then(resolve, reject) {
        if (fail) return Promise.resolve({ error: new Error("simulated database failure") }).then(resolve, reject);
        const matches = rows.filter(row => filters.every(([column, value]) => row[column] === value));
        for (const row of matches) rows.splice(rows.indexOf(row), 1);
        return Promise.resolve({ data: matches, error: null }).then(resolve, reject);
      },
    };
    return query;
  }};
  return { db, calls, rows };
}
function route({ rows = [], failDelete = false, publicKey = key1, unavailable = false } = {}) {
  const store = makeDb(rows, { fail: failDelete });
  let keyLookups = 0;
  const verifySignature = (raw, signature, options) => verifyEbayNotification(raw, signature, {
    ...options,
    getPublicKey: async requestedKid => {
      keyLookups++;
      if (unavailable) throw new Error("eBay key API unavailable");
      assert.equal(requestedKid, kid);
      return { key: publicKey, algorithm: "ECDSA", digest: "SHA256" };
    },
  });
  return {
    ...store,
    get keyLookups() { return keyLookups; },
    handler: createAccountDeletionHandler({ createDbClient: () => store.db, verifySignature, env: ENV }),
  };
}
async function send(handler, raw, signature, method = "POST", query = {}) {
  const req = request(raw, signature, method, query);
  const res = response();
  await handler(req, res);
  return res;
}

test("a real ECDSA signature over raw bytes deletes only the matching eBay connection", async () => {
  const raw = Buffer.from(JSON.stringify(payload()));
  const rows = [
    { id: "target", marketplace: "ebay", account_identifier: "seller-one" },
    { id: "different-market", marketplace: "etsy", account_identifier: "seller-one" },
    { id: "different-user", marketplace: "ebay", account_identifier: "seller-two" },
  ];
  const app = route({ rows });
  const res = await send(app.handler, raw, signed(raw));
  assert.equal(res.statusCode, 204);
  assert.equal(app.rows.length, 2);
  assert.deepEqual(app.rows.map(x => x.id).sort(), ["different-market", "different-user"]);
  assert.deepEqual(app.calls.filter(x => x.operation === "filter").map(x => [x.column, x.value]), [["marketplace", "ebay"], ["account_identifier", "seller-one"]]);
  assert.equal(app.keyLookups, 1);
});

test("a changed raw body is rejected with 412 and changes nothing", async () => {
  const original = Buffer.from(JSON.stringify(payload()));
  const changed = Buffer.from(JSON.stringify({ ...payload(), extra: "altered" }));
  const app = route({ rows: [{ id: "target", marketplace: "ebay", account_identifier: "seller-one" }] });
  const res = await send(app.handler, changed, signed(original));
  assert.equal(res.statusCode, 412);
  assert.equal(app.rows.length, 1);
  assert.equal(app.calls.length, 0);
});

test("a valid signature made by the wrong ECDSA key is rejected", async () => {
  const raw = Buffer.from(JSON.stringify(payload()));
  const app = route({ rows: [{ id: "target", marketplace: "ebay", account_identifier: "seller-one" }], publicKey: key1 });
  const res = await send(app.handler, raw, signed(raw, otherPair.privateKey));
  assert.equal(res.statusCode, 412);
  assert.equal(app.rows.length, 1);
  assert.equal(app.calls.length, 0);
});

test("a missing signature is rejected before requesting a public key", async () => {
  const raw = Buffer.from(JSON.stringify(payload()));
  const app = route({ rows: [{ id: "target", marketplace: "ebay", account_identifier: "seller-one" }] });
  const res = await send(app.handler, raw, null);
  assert.equal(res.statusCode, 412);
  assert.equal(app.keyLookups, 0);
  assert.equal(app.rows.length, 1);
});

test("an unavailable eBay key service answers 500 and deletes nothing", async () => {
  const raw = Buffer.from(JSON.stringify(payload()));
  const app = route({ rows: [{ id: "target", marketplace: "ebay", account_identifier: "seller-one" }], unavailable: true });
  const res = await send(app.handler, raw, signed(raw));
  assert.equal(res.statusCode, 500);
  assert.equal(app.rows.length, 1);
  assert.equal(app.calls.length, 0);
});

test("a validly signed notification with an empty username never runs DELETE", async () => {
  const raw = Buffer.from(JSON.stringify(payload("   ")));
  const app = route({ rows: [{ id: "target", marketplace: "ebay", account_identifier: "seller-one" }] });
  const res = await send(app.handler, raw, signed(raw));
  assert.equal(res.statusCode, 400);
  assert.equal(app.rows.length, 1);
  assert.equal(app.calls.length, 0);
});

test("a failed connection deletion answers 500", async () => {
  const raw = Buffer.from(JSON.stringify(payload()));
  const app = route({ rows: [{ id: "target", marketplace: "ebay", account_identifier: "seller-one" }], failDelete: true });
  const res = await send(app.handler, raw, signed(raw));
  assert.equal(res.statusCode, 500);
  assert.equal(app.rows.length, 1);
});

test("the eBay GET challenge remains the SHA-256 concatenation and honors a fixed URL over Host", async () => {
  const app = route();
  const challengeCode = "a-challenge-from-ebay";
  const res = await send(app.handler, Buffer.alloc(0), null, "GET", { challenge_code: challengeCode });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.challengeResponse, generateChallengeResponse(challengeCode, ENV.EBAY_DELETION_VERIFICATION_TOKEN, "https://fixed.example.test/api/channels/ebay/account-deletion"));
  assert.notEqual(res.body.challengeResponse, generateChallengeResponse(challengeCode, ENV.EBAY_DELETION_VERIFICATION_TOKEN, "https://attacker-controlled.invalid/api/channels/ebay/account-deletion"));
});

test("the official eBay application-token and public-key endpoints are used and keys are cached", async () => {
  clearEbayNotificationCaches();
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url: String(url), options });
    if (String(url).endsWith("/identity/v1/oauth2/token")) return { ok: true, json: async () => ({ access_token: "mock-app-token", expires_in: 3600 }) };
    return { ok: true, json: async () => ({ key: key1, algorithm: "ECDSA", digest: "SHA256" }) };
  };
  const first = await fetchEbayPublicKey(kid, { env: ENV, fetchImpl });
  const second = await fetchEbayPublicKey(kid, { env: ENV, fetchImpl });
  assert.equal(first.key, second.key);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, "https://api.ebay.com/identity/v1/oauth2/token");
  assert.match(calls[1].url, new RegExp(`/commerce/notification/v1/public_key/${kid}$`));
  assert.equal(calls[1].options.headers.Authorization, "Bearer mock-app-token");
  clearEbayNotificationCaches();
});

test("eBay signature helper handles the SDK-documented SHA1 digest over raw body bytes", async () => {
  const raw = Buffer.from('{ "metadata": { "topic": "MARKETPLACE_ACCOUNT_DELETION" } }');
  const header = signed(raw, pair.privateKey, "SHA1");
  const valid = await verifyEbayNotification(raw, header, { env: ENV, getPublicKey: async () => ({ key: key1, algorithm: "ECDSA", digest: "SHA1" }) });
  assert.equal(valid, true);
  const reserialized = Buffer.from(JSON.stringify(JSON.parse(raw.toString("utf8"))));
  const invalid = await verifyEbayNotification(reserialized, header, { env: ENV, getPublicKey: async () => ({ key: key1, algorithm: "ECDSA", digest: "SHA1" }) });
  assert.equal(invalid, false);
});

test("both eBay routes use raw-body signature verification and disable parsed JSON bodies", () => {
  const deletion = fs.readFileSync(require.resolve("../pages/api/channels/ebay/account-deletion.js"), "utf8");
  const deletionCore = fs.readFileSync(require.resolve("../lib/ebayAccountDeletion.js"), "utf8");
  const inventory = fs.readFileSync(require.resolve("../pages/api/inventory/ebay-webhook.js"), "utf8");
  assert.match(deletionCore, /verifyEbayNotification/);
  for (const source of [deletion, inventory]) {
    assert.match(source, /bodyParser:\s*false/);
    assert.match(source, /verifyEbayNotification|createAccountDeletionHandler/);
    assert.doesNotMatch(source, /createHmac|JSON\.stringify\(req\.body\)/);
  }
  assert.doesNotMatch(inventory, /createClient|\.from\(|\.delete\(|handleItemSold/);
});
test("public health GET handlers only inspect DATA_DIR and never create it", () => {
  for (const file of ["../pages/api/health.js", "../pages/api/empire/health.js"]) {
    const source = fs.readFileSync(require.resolve(file), "utf8");
    assert.doesNotMatch(source, /ensureDir|mkdir|writeFile|appendFile/);
    assert.match(source, /fs\.(?:promises\.)?access/);
  }
});
test("raw notification reader enforces its byte cap before verification", async () => {
  const req = Readable.from([Buffer.alloc(9)]);
  req.headers = { "content-length": "9" };
  await assert.rejects(() => readRawBody(req, 8), PayloadTooLargeError);
});

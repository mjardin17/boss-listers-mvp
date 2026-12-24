const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { SECRET_CHECKS, keyHealth, normalizeLiveStatus, alertForCheck } = require("../lib/connectionKeeper");

const fixtures = {
  complete: Object.fromEntries(SECRET_CHECKS.flatMap((item) => [
    ...item.keys.map((key) => [key, `fixture-${key}`]),
    ...(item.anyKeys || []).map((key) => [key, `fixture-${key}`]),
  ])),
};

test("reports each integration key as configured without returning any value", () => {
  const results = keyHealth(fixtures.complete);
  assert.equal(results.length, SECRET_CHECKS.length);
  assert.ok(results.every((result) => result.status === "ok" || result.status === "not_used"));
  // Amazon, Etsy and TikTok Shop are not used for this workspace, so they are
  // never reported as configured or missing — they are simply not used.
  assert.deepEqual(
    results.filter((result) => result.status === "not_used").map((result) => result.id).sort(),
    ["amazon-app", "etsy-app", "tiktok"],
  );
  const serialized = JSON.stringify(results);
  for (const value of Object.values(fixtures.complete)) assert.equal(serialized.includes(value), false);
});

test("reports absent required key names only, including alternative Instagram token names", () => {
  const results = keyHealth({});
  assert.ok(results.length > 0);
  const unusedIds = new Set(["amazon-app", "etsy-app", "tiktok"]);
  assert.ok(results.filter((result) => !unusedIds.has(result.id)).every((result) => result.status === "missing_key"));
  assert.ok(results.filter((result) => unusedIds.has(result.id)).every((result) => result.status === "not_used"));
  const instagram = results.find((result) => result.id === "instagram");
  assert.match(instagram.detail, /IG_ACCESS_TOKEN or INSTAGRAM_ACCESS_TOKEN/);
  assert.equal(JSON.stringify(results).includes("fixture-"), false);
});

test("classifies required-scope denial and expiration, and emits one-tap reconnect guidance", () => {
  assert.equal(normalizeLiveStatus({ status: "configuration_required", detail: "HTTP 403: insufficient scope" }), "missing_scope");
  assert.equal(normalizeLiveStatus({ status: "configuration_required", detail: "invalid_grant" }), "expired");
  const alert = alertForCheck({ id: "ebay", label: "eBay", status: "missing_scope", detail: "403", actionUrl: "/connected-accounts?connect=ebay" });
  assert.match(alert.text, /Reconnect and approve the requested permissions/);
  assert.equal(alert.reconnectUrl, "/connected-accounts?connect=ebay");
});

test("eBay consent and token refresh retain sell.fulfillment for order reads", () => {
  const oauth = fs.readFileSync(path.join(__dirname, "../lib/clientOAuthConnect.js"), "utf8");
  const connectors = fs.readFileSync(path.join(__dirname, "../lib/channels/apiConnectors.js"), "utf8");
  const sync = fs.readFileSync(path.join(__dirname, "../pages/api/channels/ebay/sync.js"), "utf8");
  assert.match(oauth, /sell\.fulfillment/);
  // The full refresh sends no scope, so eBay keeps every approved scope
  // (sell.fulfillment included) instead of failing with invalid_scope.
  assert.match(connectors, /analyticsOnly \? \{ scope: "[^"]*sell\.analytics\.readonly" \} : \{\}\)/);
  assert.doesNotMatch(connectors, /sell\.negotiation https:\/\/api\.ebay\.com\/oauth\/api_scope\/commerce\.message" \}/);
  // Stock sync refresh also sends no scope, so unapproved scopes cannot break it.
  assert.doesNotMatch(sync, /refresh_token: refreshToken,\s*scope:/);
});

test('Buddy reconnect prioritizes eBay, merges scheduled and live alerts and sends only supported accounts to OAuth',()=>{
  const {connectionCards}=require('../lib/connectionKeeper');
  const {snapshotRowsToAlerts}=require('../lib/connectionKeeperAlerts');
  const scheduled=snapshotRowsToAlerts([{id:'etsy',status:'expired'},{id:'ebay',status:'expired'},{id:'stripe',status:'missing_key'},{id:'social-youtube',status:'expiring_soon'}]);
  const live=[{id:'etsy',status:'ok'},{id:'social-instagram',label:'Instagram',status:'expiring_soon'},{id:'ebay',label:'eBay',status:'missing_scope'}];
  const cards=connectionCards(live,scheduled,{instagram:{},youtube:{}});
  assert.equal(cards.length,4);assert.deepEqual(cards[0].oauth,{kind:'marketplace',platform:'ebay'});
  assert.match(cards[0].text,/sell.fulfillment/);
  assert.equal(cards.find(c=>c.id==='stripe').oauth,null);
  assert.deepEqual(cards.find(c=>c.id==='social-instagram').oauth,{kind:'social',platform:'instagram'});
  assert.equal(cards.find(c=>c.id==='social-youtube').oauth.platform,'youtube');
  assert.equal(normalizeLiveStatus({status:'expiring_soon'}),'expiring_soon');
});

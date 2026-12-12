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
  assert.ok(results.every((result) => result.status === "ok"));
  const serialized = JSON.stringify(results);
  for (const value of Object.values(fixtures.complete)) assert.equal(serialized.includes(value), false);
});

test("reports absent required key names only, including alternative Instagram token names", () => {
  const results = keyHealth({});
  assert.ok(results.length > 0);
  assert.ok(results.every((result) => result.status === "missing_key"));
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
  assert.match(connectors, /scope: "[^\"]*sell\.fulfillment/);
  assert.match(sync, /scope: "[^\"]*sell\.fulfillment/);
});

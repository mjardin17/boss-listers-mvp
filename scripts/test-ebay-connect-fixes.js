"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const clientConnect = fs.readFileSync("lib/clientOAuthConnect.js", "utf8");
const callbackPage = fs.readFileSync("pages/channels/ebay-callback.js", "utf8");
const connector = fs.readFileSync("lib/channels/apiConnectors.js", "utf8");

test("both eBay connect flows request the finance and negotiation scopes needed by Buddy", () => {
  assert.match(clientConnect, /oauth\/api_scope\/sell\.finances\b/);
  assert.match(clientConnect, /oauth\/api_scope\/sell\.negotiation/);
  const browser = fs.readFileSync("lib/buddy/browser.js", "utf8");
  assert.match(browser, /oauth\/api_scope\/sell\.finances\b/);
  assert.match(browser, /oauth\/api_scope\/sell\.negotiation/);
});

test("eBay callback on custom or Tailscale hosts reads the actual URL and never silently stays Connecting", () => {
  assert.match(callbackPage, /new URLSearchParams\(window\.location\.search\)/);
  assert.match(callbackPage, /You are signed out on this address/);
  assert.match(callbackPage, /AbortSignal\.timeout\(30000\)/);
  assert.match(callbackPage, /setStatus\("error"\)/);
});

test("eBay tenant token connector supports an explicit fresh refresh after a post-order 401", () => {
  assert.match(connector, /_getAccessToken\(tenantId, analyticsOnly = false, forceRefresh = false\)/);
  assert.match(connector, /!forceRefresh && this\._accessTokenCache/);
});

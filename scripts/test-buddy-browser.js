"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createBuddyBrowser, buildEbayAuthorizeUrl, finishEbayReconnect, EBAY_SCOPES } = require("../lib/buddy/browser");

const state = "abcd1234-abcd-1234-abcd-123456789abc";
function fakeChromium({ title = "Sign in to eBay", body = "Sign in to your eBay account" } = {}) {
  const page = {
    currentUrl: "about:blank", closed: false, text: body, pageTitle: title, typed: [], clicks: [],
    url() { return this.currentUrl; },
    isClosed() { return this.closed; },
    title: async function () { return this.pageTitle; },
    locator: () => ({ innerText: async () => page.text }),
    screenshot: async () => Buffer.from("mock-screen"),
    viewportSize: () => ({ width: 1280, height: 800 }),
    mouse: { click: async (x, y) => page.clicks.push([x, y]) },
    keyboard: { insertText: async (value) => page.typed.push(value) },
    waitForTimeout: async () => {},
    goto: async function (url) { this.currentUrl = url; },
  };
  const context = { pages: () => [page], newPage: async () => page, close: async () => { page.closed = true; } };
  return { page, launch: async () => context };
}

test("eBay reconnect builds the existing full-scope authorize link and checks the flow state", () => {
  const url = buildEbayAuthorizeUrl({ state, env: { EBAY_CLIENT_ID: "public-client", EBAY_RUNAME: "https://app.example/channels/ebay-callback" } });
  const parsed = new URL(url);
  assert.equal(parsed.origin, "https://auth.ebay.com");
  assert.equal(parsed.searchParams.get("state"), state);
  assert.equal(parsed.searchParams.get("scope"), EBAY_SCOPES);
  for (const scope of ["sell.fulfillment", "sell.finance", "sell.negotiation", "sell.inventory", "sell.account", "sell.order", "commerce.message", "sell.analytics.readonly"])
    assert.ok(parsed.searchParams.get("scope").includes(scope));
  assert.throws(() => buildEbayAuthorizeUrl({ state: "bad", env: {} }), /Invalid browser OAuth state/);
});

test("mocked browser pauses at eBay login, accepts human-only controls, and never logs typed text", async () => {
  const fake = fakeChromium();
  const browser = createBuddyBrowser({ launchPersistentContext: fake.launch, profileDir: "/tmp/buddy-browser-test", env: { EBAY_CLIENT_ID: "client", EBAY_RUNAME: "https://app.example/channels/ebay-callback" } });
  const url = buildEbayAuthorizeUrl({ state, env: { EBAY_CLIENT_ID: "client", EBAY_RUNAME: "https://app.example/channels/ebay-callback" } });
  let snapshot = await browser.start({ task: "reconnect-ebay", state, url });
  assert.equal(snapshot.stage, "paused");
  assert.match(snapshot.message, /Your turn/);
  assert.equal(snapshot.mode, "human", "a login gate automatically hands control to the person");
  await browser.setMode("buddy");
  await assert.rejects(browser.click({ x: 10, y: 10, width: 1280, height: 800 }), /Take over/);
  await browser.setMode("human");
  await browser.click({ x: 12, y: 24, width: 1280, height: 800 });
  await browser.type("human-entered-private-value");
  snapshot = await browser.getSnapshot();
  assert.deepEqual(fake.page.clicks, [[12, 24]]);
  assert.deepEqual(fake.page.typed, ["human-entered-private-value"]);
  assert.equal(JSON.stringify(snapshot.log).includes("human-entered-private-value"), false);
  await assert.rejects(browser.start({ task: "other", state, url }), /not supported/);
  await browser.stop();
});

test("callback is state-matched and completion closes the browser", async () => {
  const fake = fakeChromium({ title: "BossListers callback", body: "Connecting your eBay account" });
  const browser = createBuddyBrowser({ launchPersistentContext: fake.launch, profileDir: "/tmp/buddy-browser-test", env: { EBAY_CLIENT_ID: "client", EBAY_RUNAME: "https://app.example/channels/ebay-callback" } });
  const url = buildEbayAuthorizeUrl({ state, env: { EBAY_CLIENT_ID: "client", EBAY_RUNAME: "https://app.example/channels/ebay-callback" } });
  await browser.start({ task: "reconnect-ebay", state, url });
  fake.page.currentUrl = `https://app.example/channels/ebay-callback?code=mock-code&state=${state}`;
  let snapshot = await browser.getSnapshot();
  assert.equal(snapshot.stage, "callback");
  assert.equal(snapshot.callback.code, "mock-code");
  assert.match(snapshot.url, /code=%5Bhidden%5D/);
  let cleared = false;
  await assert.rejects(finishEbayReconnect({
    browser, state, tenantId: "tenant-test", probe: async () => ({ status: "expired" }),
    persist: async () => { cleared = true; },
  }), /live account check did not pass/);
  assert.equal(cleared, false, "a failed mocked eBay check cannot clear the reminder");
  const { result, check } = await finishEbayReconnect({
    browser, state, tenantId: "tenant-test",
    probe: async (tenantId) => { assert.equal(tenantId, "tenant-test"); return { status: "connected" }; },
    persist: async (row) => { assert.equal(row.status, "ok"); cleared = true; },
  });
  snapshot = result;
  assert.equal(check.status, "connected");
  assert.equal(cleared, true);
  assert.equal(snapshot.stage, "done");
  assert.equal(snapshot.active, false);
  assert.equal(fake.page.closed, true);
});

test("only the supported eBay task and the exact approved URL can start a browser", async () => {
  const fake = fakeChromium({ title: "eBay", body: "Your seller account home" });
  const browser = createBuddyBrowser({ launchPersistentContext: fake.launch, profileDir: "/tmp/buddy-browser-test", env: { EBAY_CLIENT_ID: "client", EBAY_RUNAME: "https://app.example/channels/ebay-callback" } });
  const url = buildEbayAuthorizeUrl({ state, env: { EBAY_CLIENT_ID: "client", EBAY_RUNAME: "https://app.example/channels/ebay-callback" } });
  await assert.rejects(browser.start({ task: "browse-anything", state, url }), /not supported/);
  await assert.rejects(browser.start({ task: "reconnect-ebay", state, url: "https://evil.example" }), /did not match/);
});

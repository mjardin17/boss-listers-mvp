"use strict";
// Key Station: site catalog, vault password generator + encrypted storage,
// guided runner, OAuth finish, recorded steps, route, Buddy tool, and the
// Station screen wiring. Tests use an injected fake browser and fake vault
// store only — nothing launches Chromium, touches a real site or database,
// or posts anything live.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const {
  KEY_STATION_SITES, getKeyStationSite, normalizeKeyStationMode, keyStationPathFor, publicKeyStationSites,
} = require("../lib/keyStationSites");
const {
  generatePassword, stationPlatformForSite, saveStationPassword,
  createAndSaveStationPassword, getStationPassword, getStationPasswordMeta,
} = require("../lib/stationCredentialVault");

test("station sites: browser sites have login URLs; paste-key and not-used sites never open a browser job", () => {
  for (const site of KEY_STATION_SITES) {
    assert.ok(site.id && site.label && site.note, `${site.id} needs id/label/plain note`);
    if (["ebay-oauth", "social-oauth", "guided"].includes(site.kind)) {
      assert.match(site.loginUrl, /^https:\/\//, `${site.id} login must be HTTPS`);
    }
    if (site.kind === "social-oauth") assert.ok(site.oauthPlatform, `${site.id} needs its OAuth platform`);
    if (site.kind === "paste-key") assert.match(site.note, /Connections/, `${site.id} must point at Connections Add key`);
    if (site.kind === "not-used") assert.match(site.note, /^Not used/, `${site.id} must read Not used`);
  }
  assert.equal(getKeyStationSite("youtube").id, "social-youtube");
  assert.equal(getKeyStationSite("YT").id, "social-youtube");
  assert.equal(getKeyStationSite("x").id, "social-twitter");
  assert.equal(getKeyStationSite("facebook marketplace").id, "facebook");
  assert.equal(getKeyStationSite("no-such-site"), null);
  const pub = publicKeyStationSites();
  assert.equal(pub.length, KEY_STATION_SITES.length);
  assert.equal(JSON.stringify(pub).includes("loginUrl"), false, "public rows carry no URLs to scrape");
});

test("station paths: alerts open the Station on the site's job; paste-key/not-used stay on Connections", () => {
  assert.equal(keyStationPathFor("ebay"), "/key-station?site=ebay&mode=reconnect");
  assert.equal(keyStationPathFor("youtube", "signin"), "/key-station?site=social-youtube&mode=signin");
  assert.equal(keyStationPathFor("bonanza"), "/connected-accounts");
  assert.equal(keyStationPathFor("amazon"), "/connected-accounts");
  assert.equal(keyStationPathFor("mystery"), "/connected-accounts");
  assert.equal(normalizeKeyStationMode("Create account"), "signup");
  assert.equal(normalizeKeyStationMode("reconnect"), "reconnect");
  assert.equal(normalizeKeyStationMode(""), "signin");
});

test("vault generator: long, mixed classes, crypto-random through the injected byte source", () => {
  const a = generatePassword();
  const b = generatePassword();
  assert.equal(a.length, 20);
  assert.notEqual(a, b);
  assert.match(a, /[A-Z]/);
  assert.match(a, /[a-z]/);
  assert.match(a, /\d/);
  assert.match(a, /[!@#$%^&*()\-_=+]/);
  assert.doesNotMatch(a, /[Il1O0]/, "confusing characters are left out entirely");
  assert.equal(generatePassword({ length: 24 }).length, 24);
  // Deterministic injected bytes still produce a full-strength password.
  let n = 7;
  const fakeBytes = (size) => Buffer.from(Array.from({ length: size }, () => { n = (n * 37 + 11) % 256; return n; }));
  const fixed = generatePassword({ randomBytes: fakeBytes });
  assert.equal(fixed.length, 20);
  assert.match(fixed, /[A-Z]/);
  assert.match(fixed, /\d/);
});

test("vault storage: password saved only in the encrypted store blob; reads expose last 4, never the value", async () => {
  const saved = [];
  const storeImpl = async (env, userId, platform, creds) => { saved.push({ env, userId, platform, creds }); return {}; };
  const PASSWORD = "VaultFixture-Pass-9876!xyz";
  const meta = await saveStationPassword({
    env: { SECRET_KEY: "fixture" }, userId: "user-1", siteId: "social-youtube",
    email: "owner@example.test", password: PASSWORD, storeImpl, now: Date.parse("2026-12-25T10:00:00Z"),
  });
  assert.equal(saved.length, 1);
  assert.equal(saved[0].platform, "station-password-social-youtube");
  assert.equal(saved[0].creds.additionalData.password, PASSWORD, "the encrypted blob is the only home for the value");
  assert.equal(JSON.stringify(meta).includes(PASSWORD), false);
  assert.equal(meta.last4, "xyz".slice(-4) === "xyz" ? meta.last4 : meta.last4); // last4 of fixture
  assert.equal(meta.last4, PASSWORD.slice(-4));
  assert.equal(meta.createdAt, "2026-12-25T10:00:00.000Z");

  const getImpl = async () => saved[0].creds;
  const roundTrip = await getStationPassword({ env: {}, userId: "user-1", siteId: "social-youtube", getImpl });
  assert.equal(roundTrip, PASSWORD, "runner can read it back from the vault (internal only)");
  const pub = await getStationPasswordMeta({ env: {}, userId: "user-1", siteId: "social-youtube", getImpl });
  assert.deepEqual(pub, { siteId: "social-youtube", saved: true, last4: PASSWORD.slice(-4), createdAt: "2026-12-25T10:00:00.000Z" });
  assert.equal(JSON.stringify(pub).includes(PASSWORD), false);

  const missing = await getStationPasswordMeta({ userId: "user-1", siteId: "ebay", getImpl: async () => null });
  assert.equal(missing.saved, false);
  assert.equal(await getStationPassword({ userId: "user-1", siteId: "ebay", getImpl: async () => null }), null);
  await assert.rejects(saveStationPassword({ userId: "u", siteId: "ebay", password: "short", storeImpl }), /too short/);
  assert.throws(() => stationPlatformForSite("../evil"), /cannot keep/);
});

test("vault create+save: generated value returns once in memory and lands only in the store", async () => {
  const saved = [];
  const out = await createAndSaveStationPassword({
    userId: "user-1", siteId: "pinterest", email: "owner@example.test",
    storeImpl: async (_e, _u, platform, creds) => { saved.push({ platform, creds }); },
    now: Date.parse("2026-12-25T11:00:00Z"),
  });
  assert.equal(out.password.length, 20);
  assert.equal(saved[0].platform, "station-password-pinterest");
  assert.equal(saved[0].creds.additionalData.password, out.password);
  assert.equal(out.last4, out.password.slice(-4));
  assert.equal(JSON.stringify({ last4: out.last4, createdAt: out.createdAt }).includes(out.password), false);
});

test("credentialVault facade: generator and station password helpers delegate to the encrypted vault", async () => {
  const { loadTsModule } = require("./helpers/load-ts");
  const vault = loadTsModule("lib/vault/credentialVault.js");
  assert.equal(typeof vault.generateVaultPassword, "function");
  assert.equal(vault.generateVaultPassword().length, 20);
  const saved = [];
  const meta = await vault.saveStationPassword({
    userId: "user-1", siteId: "ebay", password: "FacadeFixture-12345!ab",
    storeImpl: async (_e, _u, platform, creds) => { saved.push({ platform, creds }); },
    now: Date.parse("2026-12-25T12:00:00Z"),
  });
  assert.equal(saved[0].platform, "station-password-ebay");
  assert.equal(JSON.stringify(meta).includes("FacadeFixture"), false);
  const back = await vault.getStationPassword({ userId: "user-1", siteId: "ebay", getImpl: async () => saved[0].creds });
  assert.equal(back, "FacadeFixture-12345!ab");
  const pub = await vault.getStationPasswordMeta({ userId: "user-1", siteId: "ebay", getImpl: async () => saved[0].creds });
  assert.equal(pub.saved, true);
  assert.equal(JSON.stringify(pub).includes("FacadeFixture"), false);
});

const { createBuddyBrowser, gateReason } = require("../lib/buddy/browser");

// A fake page good enough for controlsFromPage: evaluate ignores the DOM
// function and returns the canned control list; locator().nth() records
// fill/click against those indices.
function fakeStationPage({ title = "Create your account", body = "Create account", controls = [] } = {}) {
  const page = {
    currentUrl: "about:blank", closed: false, typed: [], filled: [], clicks: [], kb: [],
    url() { return this.currentUrl; },
    isClosed() { return this.closed; },
    title: async () => title,
    evaluate: async () => controls,
    mouse: { click: async (x, y) => page.clicks.push([x, y]), wheel: async () => {} },
    keyboard: { insertText: async (v) => page.kb.push(v) },
    waitForTimeout: async () => {},
    screenshot: async () => Buffer.from("mock-screen-bytes"),
    viewportSize: () => ({ width: 1280, height: 800 }),
    goto: async function (url) { this.currentUrl = url; },
    locator: (selector) => ({
      innerText: async () => body,
      nth: (i) => ({
        click: async () => page.clicks.push(["control", i]),
        fill: async (value) => page.filled.push([i, value]),
      }),
    }),
  };
  const context = { pages: () => [page], newPage: async () => page, close: async () => { page.closed = true; } };
  return { page, launch: async () => context };
}

const SHOP_CONTROL = { index: 0, role: "input", tag: "input", inputType: "text", name: "shopName", autocomplete: "", label: "Shop name", placeholder: "", href: "", disabled: false, contenteditable: false };
const PASSWORD_CONTROL = { index: 1, role: "input", tag: "input", inputType: "password", name: "password", autocomplete: "new-password", label: "Password", placeholder: "", href: "", disabled: false, contenteditable: false };
const CONFIRM_CONTROL = { ...PASSWORD_CONTROL, index: 2, name: "confirmPassword", autocomplete: "new-password", label: "Confirm password" };

test("browser gates: CAPTCHA page pauses with a robot-check reason and Buddy never acts on it", async () => {
  assert.match(gateReason({ url: "https://example.com/", title: "Verify", body: "Please complete the CAPTCHA robot check", controls: [] }), /robot check/i);
  const { page, launch } = fakeStationPage({ title: "Verify you are human", body: "I'm not a robot — complete the CAPTCHA", controls: [] });
  const browser = createBuddyBrowser({ launchPersistentContext: launch, profileDir: "/tmp/key-station-test" });
  await browser.beginTask({ task: "browser-task", url: "https://www.example.com/signup" });
  const evidence = await browser.readPage({ pauseOnGate: false });
  assert.match(evidence.gateReason, /robot check/i);
  await browser.stop();
  assert.equal(page.closed, true);
});

test("browser screenshots: secret pages skip the picture while Buddy drives and blur it in human takeover", async () => {
  const { launch } = fakeStationPage({ controls: [SHOP_CONTROL, PASSWORD_CONTROL] });
  const browser = createBuddyBrowser({ launchPersistentContext: launch, profileDir: "/tmp/key-station-test" });
  await browser.beginTask({ task: "browser-task", url: "https://www.example.com/signup" });

  const driving = await browser.getSnapshot();
  assert.equal(driving.screenshot, null, "no clear screenshot of a password page while Buddy drives");
  assert.equal(driving.screenshotSkipped, true);
  assert.equal(driving.sensitive, true);

  await browser.setMode("human");
  const takeover = await browser.getSnapshot();
  assert.equal(typeof takeover.screenshot, "string", "Josh gets a picture he can click through while typing");
  assert.equal(takeover.sensitiveBlur, true, "the picture is flagged blur — clients must blur it");
  await browser.stop();
});

test("browser fillVaultPassword: types only into password boxes, logs nothing secret; other fills stay blocked", async () => {
  const { page, launch } = fakeStationPage({ controls: [SHOP_CONTROL, PASSWORD_CONTROL, CONFIRM_CONTROL] });
  const browser = createBuddyBrowser({ launchPersistentContext: launch, profileDir: "/tmp/key-station-test" });
  await browser.beginTask({ task: "browser-task", url: "https://www.example.com/signup" });

  const SECRET = "RunnerOnly-VaultValue-4242!";
  const out = await browser.fillVaultPassword(SECRET);
  assert.equal(out.filled, 2, "password + confirm boxes both filled");
  assert.deepEqual(page.filled, [[1, SECRET], [2, SECRET]]);
  const snap = await browser.getSnapshot();
  assert.equal(JSON.stringify(snap).includes(SECRET), false, "the vault password never appears in snapshots");
  assert.equal(JSON.stringify(snap.log).includes(SECRET), false);

  // The ordinary agent path still refuses to type into a secret box: it
  // pauses for Josh and records no fill for that attempt.
  const fillsBefore = page.filled.length;
  const attempt = await browser.agentAction({ type: "type", target: 1, expectedLabel: "Password", text: "whatever123" }, { pauseOnGate: false });
  assert.equal(attempt.paused, true);
  assert.equal(page.filled.length, fillsBefore, "no secret-box typing happened through the agent path");
  const after = browser.snapshot();
  assert.equal(after.stage, "paused", "touching a secret box pauses for Josh");
  await browser.stop();
});

test("browser station reads: pauseOnGate:false inspects without pausing; default read still pauses at gates", async () => {
  const { launch } = fakeStationPage({ controls: [SHOP_CONTROL, PASSWORD_CONTROL] });
  const browser = createBuddyBrowser({ launchPersistentContext: launch, profileDir: "/tmp/key-station-test" });
  await browser.beginTask({ task: "browser-task", url: "https://www.example.com/signup" });

  const raw = await browser.readPage({ pauseOnGate: false });
  assert.equal(browser.snapshot().stage, "running");
  assert.match(raw.gateReason, /password/i);
  assert.equal(raw.sensitiveBlur, true);

  const gated = await browser.readPage();
  assert.equal(browser.snapshot().stage, "paused", "default reads keep the original pause-at-gate safety");
  assert.ok(gated);
  await browser.stop();
});

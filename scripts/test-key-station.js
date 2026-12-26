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
    email: "fixture-owner", password: PASSWORD, storeImpl, now: Date.parse("2026-12-25T10:00:00Z"),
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
    userId: "user-1", siteId: "pinterest", email: "fixture-owner",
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

const os = require("node:os");
const { createKeyStation } = require("../lib/keyStation");

const flush = () => new Promise((resolve) => setImmediate(resolve));
async function settle(times = 12) { for (let i = 0; i < times; i += 1) await flush(); }

// A scripted fake Buddy browser for the conductor: readPage serves the
// current scene; agentAction/fillVaultPassword record and may mutate it.
function fakeConductorBrowser(scene) {
  const calls = { beginTask: [], start: [], agent: [], filledPw: [], modes: [], pauses: [], results: [] };
  let stage = "idle"; let callback = null; let url = "about:blank";
  const browser = {
    calls,
    setScene(next) { scene = next; },
    setCallback(cb) { callback = cb; stage = "callback"; },
    snapshot() {
      return {
        active: stage !== "idle", stage, mode: calls.modes.includes("human") && stage === "paused" ? "human" : "buddy",
        message: stage === "paused" ? "Your turn: paused" : "working",
        url, title: "Buddy's browser", screenshot: null, log: [], callback,
        task: "", result: "",
      };
    },
    async getSnapshot() { return { ...browser.snapshot(), screenshot: "Zm9v", screenshotSkipped: false, sensitiveBlur: false, sensitive: false, log: [] }; },
    async readPage() { return { url, title: scene.title || "", body: scene.body || "", controls: scene.controls || [], screenshot: "", gateReason: scene.gateReason || "", sensitiveBlur: !!scene.password }; },
    async agentAction(action) {
      calls.agent.push(action);
      if (scene.onAgent) await scene.onAgent(action, browser);
      if (stage === "paused") return { paused: true };
      return { stage };
    },
    async fillVaultPassword(pw) { calls.filledPw.push(pw); if (scene.onFillPw) await scene.onFillPw(pw, browser); return { filled: 1 }; },
    async beginTask(opts) { calls.beginTask.push(opts); url = opts.url; stage = "running"; if (scene.onBegin) await scene.onBegin(opts, browser); return browser.snapshot(); },
    async start(opts) { calls.start.push(opts); url = opts.url; stage = "paused"; return browser.snapshot(); },
    async setMode(m) { calls.modes.push(m); if (m === "buddy" && stage === "paused") stage = "running"; if (m === "human") stage = "paused"; return browser.snapshot(); },
    pauseTask(reason) { calls.pauses.push(reason); stage = "paused"; return browser.snapshot(); },
    addLog() {},
    setResult(r) { calls.results.push(r); stage = r.stage || "done"; return browser.snapshot(); },
    setInspectPauseSuppressed() {},
    async stop() { stage = "idle"; currentSceneReset(); },
  };
  function currentSceneReset() { callback = null; url = "about:blank"; }
  return browser;
}

function ctl(index, over = {}) {
  return { index, role: "input", tag: "input", inputType: "text", name: "", autocomplete: "", label: "", placeholder: "", href: "", disabled: false, contenteditable: false, ...over };
}

function tempStepsFile(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "key-station-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, "steps.json");
}

const PROFILE = { email: "fixture-owner", shopName: "Fixture Shop", businessName: "Fixture Business", category: "Collectibles", contactLine: "Fixture contact line" };

test("conductor signup: fills shop name from settings, vault-generates the password, then waits at the terms gate", async (t) => {
  const stepsFile = tempStepsFile(t);
  const created = [];
  const scene = {
    title: "Join Pinterest",
    body: "Create your account. By continuing you agree to the terms.",
    controls: [
      ctl(0, { name: "shopName", label: "Shop name" }),
      ctl(1, { inputType: "password", name: "password", autocomplete: "new-password", label: "Password" }),
      ctl(2, { role: "button", tag: "button", inputType: "", label: "Agree and continue" }),
    ],
    gateReason: "This page asks for a password, one-time code, or payment detail.",
  };
  const browser = fakeConductorBrowser(scene);
  const station = createKeyStation({
    browser, stepsFile,
    profileFor: async () => ({ ...PROFILE }),
    createAndSaveStationPassword: async (o) => { created.push(o); return { password: "Generated-Fake-Pw-777!", last4: "777!", createdAt: "t" }; },
    getStationPassword: async () => null,
    getStationPasswordMeta: async () => ({ saved: false, last4: null, createdAt: null }),
  });
  await station.start({ siteId: "pinterest", mode: "signup", userId: "user-1", tenantId: "tenant-1", email: PROFILE.email });
  await settle();

  const types = browser.calls.agent.filter((a) => a.type === "type");
  assert.equal(types.length, 1);
  assert.equal(types[0].text, "Fixture Shop", "shop name came from saved settings");
  assert.equal(created.length, 1, "exactly one vault password was generated");
  assert.equal(browser.calls.filledPw.length, 1);
  assert.equal(browser.calls.filledPw[0], "Generated-Fake-Pw-777!");
  const st = station.statusSnapshot();
  assert.match(st.waitingForYou, /terms|Agree/i);
  assert.match(st.steps.map((s) => s.text).join("\n"), /Site: Pinterest\. Email: fixture-owner/);
  assert.match(st.steps.map((s) => s.text).join("\n"), /Created a strong password in your vault/);
  const joined = JSON.stringify(st) + JSON.stringify(browser.calls.agent);
  assert.equal(joined.includes("Generated-Fake-Pw-777!"), false, "the generated password never reaches steps, status, or agent logs");
  assert.equal(browser.calls.agent.some((a) => /Agree/.test(a.expectedLabel || "")), false, "Buddy never taps Agree");
});

test("conductor signin: a vault password is filled silently; without one it is Your turn and nothing is typed", async (t) => {
  const stepsFile = tempStepsFile(t);
  const scene = {
    title: "Sign in to eBay",
    body: "Welcome back",
    controls: [ctl(0, { inputType: "password", name: "password", autocomplete: "current-password", label: "Password" })],
    gateReason: "",
    onFillPw: (_pw, b) => b.setScene({ title: "Sign in to eBay", body: "Welcome back", controls: [ctl(0, { role: "button", tag: "button", inputType: "", label: "Sign in" })] }),
  };
  const browser = fakeConductorBrowser(scene);
  const station = createKeyStation({
    browser, stepsFile,
    profileFor: async () => ({ ...PROFILE }),
    getStationPassword: async () => "SavedVaultPw-111!",
    createAndSaveStationPassword: async () => { throw new Error("sign-in must never generate a new password"); },
    getStationPasswordMeta: async () => ({ saved: true, last4: "111!", createdAt: "t" }),
    detectSignedIn: async () => false,
  });
  await station.start({ siteId: "shopify", mode: "signin", userId: "user-1", email: PROFILE.email });
  await settle();
  assert.deepEqual(browser.calls.filledPw, ["SavedVaultPw-111!"]);
  const st = station.statusSnapshot();
  assert.match(st.steps.map((s) => s.text).join("\n"), /Filled the password saved in your vault/);
  assert.equal(JSON.stringify(st).includes("SavedVaultPw-111!"), false);

  const browser2 = fakeConductorBrowser({ ...scene, onFillPw: null });
  const station2 = createKeyStation({
    browser: browser2, stepsFile,
    profileFor: async () => ({ ...PROFILE }),
    getStationPassword: async () => null,
    createAndSaveStationPassword: async () => { throw new Error("must not generate on sign-in"); },
    getStationPasswordMeta: async () => ({ saved: false, last4: null, createdAt: null }),
  });
  await station2.start({ siteId: "shopify", mode: "signin", userId: "user-1", email: PROFILE.email });
  await settle();
  assert.equal(browser2.calls.filledPw.length, 0, "no vault copy means Buddy types no password");
  assert.match(station2.statusSnapshot().waitingForYou, /type the password yourself/i);
});

test("conductor gates: CAPTCHA, code, payment and consent each stop with a plain Your-turn reason", async (t) => {
  const cases = [
    { body: "I'm not a robot — complete the CAPTCHA to continue", match: /robot check|CAPTCHA/i },
    { body: "Enter the verification code we sent", controls: [ctl(0, { name: "otp", label: "One-time code" })], match: /one-time code yourself/i },
    { body: "Add a payment method to continue", controls: [ctl(0, { name: "cardNumber", label: "Card number" })], match: /payment details are always yours/i },
  ];
  for (const c of cases) {
    const browser = fakeConductorBrowser({ title: "Check", body: c.body, controls: c.controls || [], gateReason: "" });
    const station = createKeyStation({
      browser, stepsFile: tempStepsFile(t),
      profileFor: async () => ({ ...PROFILE }),
      getStationPassword: async () => null,
      getStationPasswordMeta: async () => ({ saved: false, last4: null, createdAt: null }),
    });
    await station.start({ siteId: "pinterest", mode: "signin", userId: "user-1", email: PROFILE.email });
    await settle();
    assert.match(station.statusSnapshot().waitingForYou, c.match, c.body);
    assert.equal(browser.calls.agent.some((a) => a.type === "click"), false, "Buddy clicks nothing at a gate");
  }
});

test("conductor continue: Done, continue re-checks; a cleared gate on a guided site finishes and records steps", async (t) => {
  const stepsFile = tempStepsFile(t);
  let signedIn = false;
  const scene = {
    title: "Sign in to Pinterest",
    body: "Sign in",
    controls: [ctl(0, { inputType: "password", name: "password", autocomplete: "current-password", label: "Password" })],
    gateReason: "",
  };
  const browser = fakeConductorBrowser(scene);
  const station = createKeyStation({
    browser, stepsFile,
    profileFor: async () => ({ ...PROFILE }),
    getStationPassword: async () => null,
    getStationPasswordMeta: async () => ({ saved: false, last4: null, createdAt: null }),
    detectSignedIn: async () => signedIn,
  });
  await station.start({ siteId: "pinterest", mode: "signin", userId: "user-1", email: PROFILE.email });
  await settle();
  assert.match(station.statusSnapshot().waitingForYou, /type the password yourself/i);

  // Josh types it himself (takeover keys never reach the conductor), the
  // page now shows his signed-in home, and he taps Done, continue.
  signedIn = true;
  browser.setScene({ title: "Your boards", body: "Your boards", controls: [] });
  await station.continueRun();
  await settle();
  const st = station.statusSnapshot();
  assert.equal(st.finished, true);
  assert.match(st.steps.map((s) => s.text).join("\n"), /finish any Connect step on Connections/i);
  const recorded = JSON.parse(fs.readFileSync(stepsFile, "utf8"));
  assert.ok(recorded.sites.pinterest.signin.steps.length >= 2, "the run recorded its step list per site");

  // Next run on the same site+mode opens with the recorded steps.
  const browser2 = fakeConductorBrowser({ title: "Sign in", body: "Sign in", controls: [] });
  const station2 = createKeyStation({
    browser: browser2, stepsFile,
    profileFor: async () => ({ ...PROFILE }),
    getStationPassword: async () => null,
    getStationPasswordMeta: async () => ({ saved: false, last4: null, createdAt: null }),
    detectSignedIn: async () => false,
  });
  await station2.start({ siteId: "pinterest", mode: "signin", userId: "user-1", email: PROFILE.email });
  assert.match(station2.statusSnapshot().steps.map((s) => s.text).join("\n"), /Last time on Pinterest/);
});

test("conductor social OAuth: signed-in opens the authorize URL; callback finish stores tokens and marks Working", async (t) => {
  const stepsFile = tempStepsFile(t);
  const scene = { title: "Google sign in", body: "Sign in with Google", controls: [], gateReason: "" };
  const browser = fakeConductorBrowser(scene);
  const finished = [];
  const persisted = [];
  const station = createKeyStation({
    browser, stepsFile,
    profileFor: async () => ({ ...PROFILE }),
    getStationPassword: async () => "VaultPwYouTube-222!",
    getStationPasswordMeta: async () => ({ saved: true, last4: "222!", createdAt: "t" }),
    detectSignedIn: async (_e, cur) => !!cur.oauthState || _e.body.includes("signed in home"),
    buildSocialAuthorizeUrl: async ({ platform, userId }) => {
      assert.equal(platform, "youtube");
      assert.equal(userId, "user-1");
      return { url: "https://accounts.google.test/o/oauth2/auth?state=fixed-state", state: "fixed-state" };
    },
    finishSocialOAuth: async (o) => { finished.push(o); return { platform: o.platform, accountIdentifier: "Fixture Channel" }; },
    persistWorking: async (row) => { persisted.push(row); },
  });
  // Sign-in page shows a password box first; vault fills it (scene has none -> runner waits is wrong here,
  // so drive via signed-in home directly: youtube signin opens authorize only after detection).
  browser.setScene({ title: "Home", body: "signed in home", controls: [] });
  await station.start({ siteId: "social-youtube", mode: "signin", userId: "user-1", email: PROFILE.email });
  await settle();
  assert.equal(browser.calls.beginTask.length, 2, "login page, then the OAuth authorize page");
  assert.equal(browser.calls.beginTask[1].station.state, "fixed-state");
  assert.match(browser.calls.beginTask[1].url, /accounts\.google\.test/);

  browser.setCallback({ code: "fake-oauth-code", state: "fixed-state" });
  await station.continueRun();
  await settle();
  assert.equal(finished.length, 1);
  assert.equal(finished[0].code, "fake-oauth-code");
  assert.equal(finished[0].platform, "youtube");
  assert.equal(persisted[0].id, "social-youtube");
  assert.equal(persisted[0].status, "ok");
  const st = station.statusSnapshot();
  assert.equal(st.finished, true);
  assert.equal(st.callback, null, "social codes never leave the server in status");
  assert.equal(JSON.stringify(st).includes("fake-oauth-code"), false);
  assert.match(st.steps.map((s) => s.text).join("\n"), /tokens are saved in the vault and Connections shows it Working/);
});

test("conductor ebay reconnect: opens the proven authorize flow and waits for Josh's own approval", async (t) => {
  const browser = fakeConductorBrowser({ title: "eBay", body: "Approve", controls: [] });
  const station = createKeyStation({
    browser, stepsFile: tempStepsFile(t),
    env: { EBAY_CLIENT_ID: "fixture-client", EBAY_RUNAME: "https://app.example.test/channels/ebay-callback" },
    randomState: () => "abcd1234-abcd-1234-abcd-123456789abc",
    profileFor: async () => ({ ...PROFILE }),
    getStationPasswordMeta: async () => ({ saved: false, last4: null, createdAt: null }),
  });
  await station.start({ siteId: "ebay", mode: "reconnect", userId: "user-1", email: PROFILE.email });
  assert.equal(browser.calls.start.length, 1);
  assert.equal(browser.calls.start[0].task, "reconnect-ebay");
  assert.match(browser.calls.start[0].url, /^https:\/\/auth\.ebay\.com\/oauth2\/authorize\?/);
  assert.match(browser.calls.start[0].url, /state=abcd1234-abcd-1234-abcd-123456789abc/);
  assert.match(station.statusSnapshot().waitingForYou, /tap Approve yourself/i);
  assert.equal(browser.calls.agent.length, 0, "Buddy takes no action on the eBay approval page");
});

test("conductor refusals: paste-key, not-used, unknown and busy browser are plain errors", async (t) => {
  const browser = fakeConductorBrowser({ title: "x", body: "y", controls: [] });
  const station = createKeyStation({ browser, stepsFile: tempStepsFile(t), profileFor: async () => ({ ...PROFILE }) });
  await assert.rejects(station.start({ siteId: "bonanza", userId: "u" }), /Add key/);
  await assert.rejects(station.start({ siteId: "amazon", userId: "u" }), /Not used for this workspace/);
  await assert.rejects(station.start({ siteId: "myspace", userId: "u" }), /Choose a site/);
  await station.start({ siteId: "pinterest", mode: "signin", userId: "u", email: PROFILE.email });
  await assert.rejects(station.start({ siteId: "ebay", userId: "u" }), /already has a job/);
  await station.cancel();
});

const Module = require("node:module");
const tsxTranspile = require("typescript");
function loadRouteWith(stubs) {
  const filename = path.resolve(__dirname, "../pages/api/buddy/key-station.js");
  const source = fs.readFileSync(filename, "utf8");
  const compiled = tsxTranspile.transpileModule(source, { compilerOptions: { module: tsxTranspile.ModuleKind.CommonJS, target: tsxTranspile.ScriptTarget.ES2020, esModuleInterop: true } }).outputText
    .replace('const node_module_1 = require("node:module");\n', "")
    .replace("const require = (0, node_module_1.createRequire)(import.meta.url);\n", "");
  const mod = new Module(filename, module);
  mod.filename = filename;
  mod.paths = Module._nodeModulePaths(path.dirname(filename));
  const orig = mod.require.bind(mod);
  mod.require = (id) => Object.hasOwn(stubs, id) ? stubs[id] : orig(id);
  mod._compile(compiled, filename);
  return mod.exports.default;
}
function fakeRes() {
  return { code: null, body: null, headers: {}, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; }, setHeader(k, v) { this.headers[k] = v; return this; } };
}

test("route: owner-only; start/continue/status delegate to the station with the session identity", async () => {
  const calls = [];
  const fakeStation = {
    start: async (o) => { calls.push(["start", o]); return { stage: "running", steps: [] }; },
    status: async (o) => { calls.push(["status", o]); return { stage: "running", steps: [], screenshot: "Zm9v" }; },
    continueRun: async () => { calls.push(["continue"]); return { stage: "running", steps: [] }; },
    statusSnapshot: () => ({ steps: [] }),
    finishSocial: async () => { calls.push(["finish-social"]); return { ok: true }; },
    completeEbay: async () => { calls.push(["complete-ebay"]); return { ok: true }; },
    cancel: async () => { calls.push(["cancel"]); return { stage: "idle" }; },
  };
  const fakeBrowser = { setMode: async () => ({}), click: async () => ({}), type: async () => ({}) };
  const handler = loadRouteWith({
    "../../../lib/requireSession": { requireOwnerSession: async () => ({ userId: "user-1", tenantId: "tenant-1", email: "fixture-owner" }) },
    "../../../lib/keyStation": { createKeyStation: () => fakeStation, station: fakeStation },
    "../../../lib/buddy/browser": { browser: fakeBrowser },
    "../../../lib/stockBannerSettings": { readBannerSettings: () => ({ contactLine: "" }) },
    "../../../lib/supabaseRest": { rest: async () => [] },
  });

  let res = fakeRes();
  await handler({ method: "POST", body: { action: "start", siteId: "social-youtube", mode: "signup" } }, res);
  assert.equal(res.code, 200);
  assert.equal(calls[0][0], "start");
  assert.equal(calls[0][1].userId, "user-1");
  assert.equal(calls[0][1].tenantId, "tenant-1");
  assert.equal(calls[0][1].email, "fixture-owner");

  res = fakeRes();
  await handler({ method: "GET" }, res);
  assert.equal(res.code, 200);
  assert.equal(res.body.screenshot, "Zm9v");

  res = fakeRes();
  await handler({ method: "POST", body: { action: "bogus" } }, res);
  assert.equal(res.code, 400);
  assert.match(res.body.error, /Unknown Key Station action/);
});

test("route: non-owner never reaches the station", async () => {
  let reached = false;
  const handler = loadRouteWith({
    "../../../lib/requireSession": { requireOwnerSession: async (_req, res) => { res.status(403).json({ ok: false, error: "owner only" }); return null; } },
    "../../../lib/keyStation": { createKeyStation: () => ({ start: async () => { reached = true; return {}; }, status: async () => { reached = true; return {}; } }) },
    "../../../lib/buddy/browser": { browser: {} },
  });
  const res = fakeRes();
  await handler({ method: "POST", body: { action: "start", siteId: "ebay" } }, res);
  assert.equal(res.code, 403);
  assert.equal(reached, false);
});

const { loadTsModule } = require("./helpers/load-ts");
const buddyTools = loadTsModule("lib/buddy/tools.ts");

test("Buddy key_station: start opens the job with NO Confirm card; secret args are refused", async () => {
  const calls = [];
  const deps = {
    keyStationAction: async (action, payload) => {
      calls.push([action, payload]);
      if (payload.siteId === "bonanza") throw new Error("Bonanza uses pasted Developer/Cert keys — tap Add key on Connections instead.");
      return {
        ok: true, active: true, siteId: payload.siteId || "social-youtube", siteLabel: "YouTube", mode: payload.mode || "signin",
        stage: "running", waitingForYou: null, finished: false,
        steps: [{ text: "Opening YouTube sign-in…" }, { text: "Filled your shop name from saved settings." }],
        recordedSteps: [], vaultSaved: { saved: true, last4: "777!" },
      };
    },
  };

  const started = await buddyTools.runTool("key_station", { action: "start", site: "youtube", mode: "signup" }, deps);
  assert.equal(calls[0][0], "start");
  assert.equal(calls[0][1].siteId, "social-youtube");
  assert.equal(calls[0][1].mode, "signup");
  assert.equal(started.action, undefined, "asking is the permission — no Confirm card for a Station job");
  assert.match(started.result.note, /his asking is the permission/i);
  assert.equal(started.result.steps.length, 2);
  assert.deepEqual(started.links, [{ label: "Open Key Station — YouTube", path: "/key-station?site=social-youtube&mode=signup" }]);

  const status = await buddyTools.runTool("key_station", { action: "status" }, deps);
  assert.equal(status.result.vaultSaved.last4, "777!");
  assert.equal(JSON.stringify(status.result).includes("Generated-Fake-Pw"), false);

  const secret = await buddyTools.runTool("key_station", { action: "start", site: "ebay", password: "chat-typed-secret-123" }, deps);
  assert.match(secret.result.error, /never takes a password/i);
  assert.equal(calls.filter((c) => c[0] === "start").length, 1, "the secret attempt never started a job");

  const pasteKey = await buddyTools.runTool("key_station", { action: "start", site: "bonanza" }, deps);
  assert.match(pasteKey.result.error, /Add key on Connections/);

  const unknown = await buddyTools.runTool("key_station", { action: "dance" }, deps);
  assert.match(unknown.result.error, /Use action "status"/);

  assert.ok(buddyTools.BUDDY_TOOL_NAMES.includes("key_station"));
  assert.deepEqual(buddyTools.BUDDY_TOOL_ROUTES.key_station, ["/api/buddy/key-station"]);
});

test("alert paths: one tap from an alert opens the Station on that site's reconnect; paste-key stays on Connections", () => {
  const { phoneReconnectPath, postingFixUrl, postingAccountForId } = require("../lib/connectionKeeperAlerts");
  const probes = require("../lib/socialAccountProbes");
  assert.equal(phoneReconnectPath("ebay"), "/key-station?site=ebay&mode=reconnect");
  assert.equal(phoneReconnectPath("social-youtube"), "/key-station?site=social-youtube&mode=reconnect");
  assert.equal(phoneReconnectPath("pinterest"), "/key-station?site=pinterest&mode=reconnect");
  assert.equal(phoneReconnectPath("shopify"), "/key-station?site=shopify&mode=reconnect");
  assert.equal(phoneReconnectPath("whatnot"), "/connected-accounts?connect=whatnot");
  assert.equal(phoneReconnectPath("bonanza"), "/connected-accounts");
  assert.equal(phoneReconnectPath("amazon"), "/connected-accounts");
  for (const account of probes.POSTING_ACCOUNTS) {
    if (account.id === "facebook-page" || account.id === "bluesky") continue;
    assert.equal(account.fixUrl, keyStationPathFor(account.healthPlatform, "reconnect"), `${account.id} fixUrl opens its Station job`);
    assert.equal(postingFixUrl(account, {}), account.fixUrl);
  }
  assert.equal(postingAccountForId("youtube").fixUrl, "/key-station?site=social-youtube&mode=reconnect");
  const { reconnectLinkFor } = require("../lib/buddy/accounts");
  assert.equal(reconnectLinkFor("youTube"), "/key-station?site=social-youtube&mode=reconnect");
  assert.equal(reconnectLinkFor("etsy"), "/connected-accounts");
  assert.equal(reconnectLinkFor("facebook"), "/connected-accounts");
});

test("station page: 1s live poll, Your turn banner + Done continue, screenshot privacy, alert autostart", () => {
  const page = fs.readFileSync(path.resolve(__dirname, "../pages/key-station.js"), "utf8");
  assert.match(page, /setInterval\(load, 1000\)/, "screenshots refresh every second");
  assert.match(page, /\/api\/buddy\/key-station/);
  assert.match(page, /Your turn/);
  assert.match(page, /Done, continue/);
  assert.match(page, /Waiting for YOU/);
  assert.match(page, /screenshotSkipped/);
  assert.match(page, /sensitiveBlur \? "blur\(7px\)"/);
  assert.match(page, /type="password"/, "takeover typing is hidden");
  assert.match(page, /router\.query\.site/, "alert deep link selects the site");
  assert.match(page, /normalizeKeyStationMode/);
  assert.match(page, /\/api\/channels\/ebay\/callback/, "eBay finish reuses the existing callback handoff");
  assert.match(page, /complete-ebay/);
  assert.match(page, /What Buddy is doing/);
  assert.match(page, /Recorded steps/);
  assert.match(page, /never solves|Robot checks are always yours/);
  assert.doesNotMatch(page, /solveCaptcha|autoApprove|acceptTerms/);
  // Connections links into the Station on reconnect rows.
  const connections = fs.readFileSync(path.resolve(__dirname, "../pages/connected-accounts.js"), "utf8");
  assert.match(connections, /\/key-station\?site=\$\{encodeURIComponent\(id\)\}&mode=reconnect/);
  assert.match(connections, /Open in Key Station/);
});

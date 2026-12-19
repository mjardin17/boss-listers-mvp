// Setup Guide: the step checks, progress memory, the site probe, the help
// chat's safety rules, and the service that ties them together. Everything
// runs on fakes, so no network or database is needed.
const test = require("node:test");
const assert = require("node:assert/strict");
const checks = require("../lib/setupGuide/checks");
const { SETUP_STEPS, STEP_IDS } = require("../lib/setupGuide/steps");
const { probeSite } = require("../lib/setupGuide/siteProbe");
const help = require("../lib/setupGuide/helpChat");
const service = require("../lib/setupGuide/service");

// ---------- facts helpers ----------

function facts(overrides = {}) {
  return { ...checks.emptyFacts(), ...overrides };
}
const ebayConnected = { id: "ebay", label: "eBay", status: "connected", detail: "ok", missingEnv: [], syncCapable: true };
const etsyNotConnected = { id: "etsy", label: "Etsy", status: "not_connected", detail: "", missingEnv: [], syncCapable: false };
const allDone = facts({
  signedIn: true,
  sites: [ebayConnected],
  autoSync: { enabled: true, lastSuccessfulSyncAt: "2026-12-16T10:00:00.000Z" },
  listings: { hasManualProduct: true, hasLivePublish: true },
  orders: { hasOrders: true },
  setupChecks: {
    whatnot: { status: "connected" },
    pinterest: { status: "connected" },
    empire: { keys: { shared: true, edit: true, buddy: true }, migration202612180001: { known: true, applied: true }, empireRoutesMigration: { known: true, applied: true } },
    connectionMonitor: { scheduleConfigured: true, configured: true, migration: { known: true, applied: true }, recent: true, status: "ok", healthy: true, lastCheckedAt: "2026-12-17T11:00:00.000Z", checked: 2, warnings: 0 },
  },
});

// ---------- steps definition ----------

test("the guide includes the original six steps and the four real integration checks", () => {
  assert.deepEqual(STEP_IDS, ["account", "connect_sites", "auto_sync", "first_listing", "approve_listing", "see_sales", "whatnot_setup", "pinterest_setup", "empire_routes", "connection_monitor"]);
  assert.deepEqual(SETUP_STEPS.map((s) => s.order), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
});

test("every step points at an in-app page and says where to tap", () => {
  for (const step of SETUP_STEPS) {
    assert.ok(step.where.href.startsWith("/"), `${step.id} href must be an in-app path`);
    assert.ok(step.where.label && step.tap && step.what, `${step.id} needs copy`);
  }
});

test("no step asks the customer to send or paste a password, token or key", () => {
  const copy = JSON.stringify(SETUP_STEPS);
  assert.ok(!/(send|paste|share|type|post|email)\s+(us\s+|me\s+)?(your\s+|the\s+)?(api\s*key|token|secret|password)/i.test(copy));
});

// ---------- each check, on its own ----------

test("account: done only when signed in", () => {
  assert.equal(checks.checkAccount(facts({ signedIn: false })).done, false);
  assert.equal(checks.checkAccount(facts({ signedIn: true })).done, true);
});

test("connect sites: one really connected site is enough; none is not", () => {
  assert.equal(checks.checkConnectSites(facts({ sites: [etsyNotConnected] })).done, false);
  assert.equal(checks.checkConnectSites(facts({ sites: [etsyNotConnected, ebayConnected] })).done, true);
});

test("connect sites: a missing site approval says what to do and where", () => {
  const awaiting = { id: "etsy", label: "Etsy", status: "awaiting_approval", detail: "", missingEnv: [], syncCapable: false };
  const result = checks.checkConnectSites(facts({ sites: [awaiting] }));
  assert.equal(result.done, false);
  const blocker = result.blockers.find((b) => b.kind === "site_approval_missing");
  assert.ok(blocker, "approval blocker present");
  assert.match(blocker.message, /Etsy hasn't approved Boss Listers yet/);
  assert.equal(blocker.where.href, "/connected-accounts");
});

test("connect sites: a missing server key names the setting, never a value", () => {
  const missing = { id: "ebay", label: "eBay", status: "configuration_required", detail: "", missingEnv: ["EBAY_CLIENT_ID", "EBAY_CLIENT_SECRET"], syncCapable: true };
  const result = checks.checkConnectSites(facts({ sites: [missing] }));
  const blocker = result.blockers.find((b) => b.kind === "key_missing");
  assert.ok(blocker);
  assert.match(blocker.message, /EBAY_CLIENT_ID, EBAY_CLIENT_SECRET/);
  assert.match(blocker.message, /Never paste/);
});

test("connect sites: a failed live check reports the error and asks to retry", () => {
  const broken = { id: "shopify", label: "Shopify", status: "error", detail: "timeout", missingEnv: [], syncCapable: false };
  const blocker = checks.checkConnectSites(facts({ sites: [broken] })).blockers.find((b) => b.kind === "site_error");
  assert.ok(blocker);
  assert.match(blocker.message, /Shopify didn't answer the check: timeout/);
});

test("auto sync: needs a connected sync site, the switch on, and a finished sync", () => {
  const noSite = checks.checkAutoSync(facts({ sites: [etsyNotConnected], autoSync: { enabled: true, lastSuccessfulSyncAt: "x" } }));
  assert.equal(noSite.done, false);
  assert.equal(noSite.blockers[0].kind, "no_sync_site", "enabling sync with no eBay must not count as done");

  const off = checks.checkAutoSync(facts({ sites: [ebayConnected] }));
  assert.equal(off.done, false);
  assert.equal(off.blockers[0].kind, "switch_off");

  const noRun = checks.checkAutoSync(facts({ sites: [ebayConnected], autoSync: { enabled: true, lastSuccessfulSyncAt: null } }));
  assert.equal(noRun.done, false, "a switch that is on is not done until a sync really finished");
  assert.equal(noRun.blockers[0].kind, "no_sync_run");

  assert.equal(checks.checkAutoSync(facts({ sites: [ebayConnected], autoSync: { enabled: true, lastSuccessfulSyncAt: "t" } })).done, true);
});

test("first listing: done once the customer has a manual product", () => {
  assert.equal(checks.checkFirstListing(facts()).done, false);
  assert.equal(checks.checkFirstListing(facts({ listings: { hasManualProduct: true, hasLivePublish: false } })).done, true);
});

test("approve listing: needs a draft first, then a real live publish", () => {
  const none = checks.checkApproveListing(facts());
  assert.equal(none.done, false);
  assert.equal(none.blockers[0].kind, "needs_listing_first");

  const draftOnly = checks.checkApproveListing(facts({ listings: { hasManualProduct: true, hasLivePublish: false } }));
  assert.equal(draftOnly.done, false, "a draft is not an approval");
  assert.equal(draftOnly.blockers[0].kind, "not_approved");

  assert.equal(checks.checkApproveListing(facts({ listings: { hasManualProduct: true, hasLivePublish: true } })).done, true);
});

test("see sales: done after a real order or after the Orders page really loaded", () => {
  const fresh = checks.checkSeeSales(facts());
  assert.equal(fresh.done, false);
  assert.deepEqual(fresh.blockers, [], "no sales yet is not an error");
  assert.match(fresh.note, /normal/);
  assert.equal(checks.checkSeeSales(facts({ orders: { hasOrders: true } })).done, true);
  assert.equal(checks.checkSeeSales(facts({ visits: { ordersViewedAt: "2026-12-17T09:00:00.000Z" } })).done, true);
});

// ---------- the whole guide ----------

test("evaluateSteps: nothing is done on empty facts, and the first step is current", () => {
  const evaluated = checks.evaluateSteps(checks.emptyFacts());
  assert.equal(evaluated.completed, 0);
  assert.equal(evaluated.currentStepId, "account");
  assert.ok(evaluated.steps.every((s) => s.done === false));
});

test("evaluateSteps: a fully set-up customer has every step done and no current step", () => {
  const evaluated = checks.evaluateSteps(allDone);
  assert.equal(evaluated.completed, 10);
  assert.equal(evaluated.currentStepId, null);
  assert.ok(evaluated.steps.every((s) => s.status === "done"));
});

test("evaluateSteps: a missing key or site approval marks the step needs_attention", () => {
  const broken = facts({
    signedIn: true,
    sites: [{ id: "etsy", label: "Etsy", status: "awaiting_approval", detail: "", missingEnv: [], syncCapable: false }],
  });
  const evaluated = checks.evaluateSteps(broken);
  const connect = evaluated.steps.find((s) => s.id === "connect_sites");
  assert.equal(connect.status, "needs_attention");
  assert.equal(evaluated.currentStepId, "connect_sites");
});

test("a later step never counts as done just because an earlier one is missing", () => {
  // Approval and sales are real facts here, but no sync site exists. Auto sync
  // must still be not done.
  const evaluated = checks.evaluateSteps(facts({
    signedIn: true,
    sites: [etsyNotConnected],
    autoSync: { enabled: true, lastSuccessfulSyncAt: "t" },
    listings: { hasManualProduct: true, hasLivePublish: true },
    orders: { hasOrders: true },
  }));
  assert.equal(evaluated.steps.find((s) => s.id === "auto_sync").done, false);
  assert.equal(evaluated.steps.find((s) => s.id === "connect_sites").done, false);
});

// ---------- progress memory ----------

test("reconcileProgress records first-done only for steps whose check passed now", () => {
  const evaluated = checks.evaluateSteps(facts({ signedIn: true, sites: [ebayConnected] }));
  const changes = checks.reconcileProgress({}, evaluated, "2026-12-17T10:00:00.000Z");
  assert.deepEqual(changes.map((c) => c.stepId), ["account", "connect_sites"]);
  assert.ok(changes.every((c) => c.firstDoneAt === "2026-12-17T10:00:00.000Z"));
});

test("reconcileProgress never writes a step that is not done, and keeps the first date", () => {
  const notDone = checks.evaluateSteps(checks.emptyFacts());
  assert.deepEqual(checks.reconcileProgress({}, notDone, "now"), []);

  const done = checks.evaluateSteps(allDone);
  const previous = { account: { firstDoneAt: "2026-01-01T00:00:00.000Z" } };
  const changes = checks.reconcileProgress(previous, done, "2026-12-17T10:00:00.000Z");
  assert.ok(!changes.some((c) => c.stepId === "account"), "an earlier first-done date is kept");
  assert.equal(changes.length, 9);
});

test("reconcileProgress does not turn a step done when its check now fails", () => {
  // Progress memory says "done" once, but the real check now fails: the
  // evaluated result is not done, and nothing is written for it.
  const previous = { connect_sites: { firstDoneAt: "2026-01-01T00:00:00.000Z" } };
  const evaluated = checks.evaluateSteps(facts({ signedIn: true, sites: [etsyNotConnected] }));
  const changes = checks.reconcileProgress(previous, evaluated, "now");
  assert.ok(!changes.some((c) => c.stepId === "connect_sites"));
  assert.equal(evaluated.steps.find((s) => s.id === "connect_sites").done, false);
});

// ---------- site probe (real checks, with fake network) ----------

const fakeConnector = (live, env = []) => class {
  static get ENV() {
    return env;
  }
  async testTenantConnection() {
    if (live instanceof Error) throw live;
    return live;
  }
};
const siteDef = { id: "ebay", label: "eBay", rpc: "ebay", connector: "EbayConnector", syncCapable: true };
const envOk = { SUPABASE_URL: "https://db.example.test", SUPABASE_ANON_KEY: "anon" };
function rpcFetch(rows, status = 200) {
  return async () => ({ ok: status < 400, status, json: async () => rows });
}

test("probeSite: a stored connection is only 'connected' after a live API check passes", async () => {
  const result = await probeSite(siteDef, {
    session: { accessToken: "SECRET-ACCESS-TOKEN", tenantId: "t1" },
    env: envOk,
    connectorFactory: () => fakeConnector({ status: "connected", detail: "Live check passed." }),
    fetchImpl: rpcFetch([{ connected: true }]),
  });
  assert.equal(result.status, "connected");
});

test("probeSite: no stored connection and missing server keys reports configuration_required", async () => {
  const result = await probeSite(siteDef, {
    session: { accessToken: "t", tenantId: "t1" },
    env: envOk,
    connectorFactory: () => fakeConnector({ status: "connected" }, ["EBAY_CLIENT_ID"]),
    fetchImpl: rpcFetch([{ connected: false }]),
  });
  assert.equal(result.status, "configuration_required");
  assert.deepEqual(result.missingEnv, ["EBAY_CLIENT_ID"]);
});

test("probeSite: a connector's own awaiting_approval status comes through unchanged", async () => {
  const result = await probeSite(siteDef, {
    session: { accessToken: "t", tenantId: "t1" },
    env: envOk,
    connectorFactory: () => fakeConnector({ status: "awaiting_approval", detail: "Waiting on eBay." }),
    fetchImpl: rpcFetch([{ connected: true }]),
  });
  assert.equal(result.status, "awaiting_approval");
});

test("probeSite: failures become status 'error' and never throw or leak the token", async () => {
  const rpcDown = await probeSite(siteDef, {
    session: { accessToken: "SECRET-ACCESS-TOKEN", tenantId: "t1" },
    env: envOk,
    connectorFactory: () => fakeConnector({ status: "connected" }),
    fetchImpl: rpcFetch([], 500),
  });
  assert.equal(rpcDown.status, "error");
  assert.ok(!JSON.stringify(rpcDown).includes("SECRET-ACCESS-TOKEN"));

  const liveThrows = await probeSite(siteDef, {
    session: { accessToken: "SECRET-ACCESS-TOKEN", tenantId: "t1" },
    env: envOk,
    connectorFactory: () => fakeConnector(new Error("boom SECRET-ACCESS-TOKEN")),
    fetchImpl: rpcFetch([{ connected: true }]),
  });
  assert.equal(liveThrows.status, "error");
  assert.ok(!JSON.stringify(liveThrows).includes("SECRET-ACCESS-TOKEN"));

  const unknown = await probeSite(siteDef, {
    session: { accessToken: "t", tenantId: "t1" },
    env: envOk,
    connectorFactory: () => fakeConnector({ status: "something_new" }),
    fetchImpl: rpcFetch([{ connected: true }]),
  });
  assert.equal(unknown.status, "error", "an unrecognised status is never shown as connected");
});

// ---------- help chat ----------

test("free models only: an OpenRouter id must end in :free", () => {
  assert.equal(help.isFreeModel("meta-llama/llama-3.2-11b-vision-instruct:free"), true);
  assert.equal(help.isFreeModel("openai/gpt-4o"), false);
  assert.equal(help.isFreeModel(""), false);
  assert.equal(help.isFreeModel(undefined), false);
});

test("a paid SETUP_HELP_MODEL is ignored in favour of the default free model", () => {
  assert.deepEqual(help.resolveHelpModel({ SETUP_HELP_MODEL: "openai/gpt-4o" }), { model: help.DEFAULT_HELP_MODEL, fellBack: true });
  assert.deepEqual(help.resolveHelpModel({ SETUP_HELP_MODEL: "x/y:free" }), { model: "x/y:free", fellBack: false });
  assert.equal(help.resolveHelpModel({}).model, help.DEFAULT_HELP_MODEL);
  assert.ok(help.isFreeModel(help.DEFAULT_HELP_MODEL));
});

test("questions containing passwords, tokens or keys are refused, and not echoed", () => {
  const secrets = [
    "my password: hunter22xx",
    "here is sk-notarealkey0000000000",
    "EBAY_CLIENT_SECRET=abc123def",
    "token = eyJhbGciOi.eyJzdWIiOiIx.abcdefghijk",
    "the key is 0123456789abcdef0123456789abcdef",
  ];
  for (const text of secrets) {
    const result = help.screenQuestion(text);
    assert.equal(result.ok, false, `should refuse: ${text}`);
    assert.equal(result.reason, "secret");
    assert.ok(!result.message.includes(text), "the refusal must not repeat the secret");
  }
  assert.equal(help.screenQuestion("What token is needed for eBay?").ok, true, "a plain question is not a secret");
  assert.equal(help.screenQuestion("How do I connect eBay?").ok, true);
});

test("empty and over-long questions are invalid, not refused", () => {
  assert.equal(help.screenQuestion("   ").reason, "invalid");
  assert.equal(help.screenQuestion("a".repeat(501)).reason, "invalid");
});

test("without a model key the chat still answers common questions from the FAQ", async () => {
  let called = false;
  const out = await help.answerHelpQuestion({
    question: "How do I connect eBay?",
    stepId: "connect_sites",
    env: {},
    fetchImpl: async () => {
      called = true;
      return { ok: true, json: async () => ({}) };
    },
  });
  assert.equal(out.source, "faq");
  assert.equal(out.helpAvailable, false);
  assert.match(out.answer, /Connected accounts/);
  assert.equal(called, false, "no key means no network call");
});

test("without a key and with no FAQ match, it says plainly that help is off", async () => {
  const out = await help.answerHelpQuestion({ question: "Tell me a joke about llamas", env: {} });
  assert.equal(out.source, "faq");
  assert.match(out.answer, /isn't turned on/);
});

test("with a key, the model is called with the free model and a context-only prompt", async () => {
  let sent = null;
  const out = await help.answerHelpQuestion({
    question: "What's next?",
    stepId: "auto_sync",
    stepContext: { title: "Turn on automatic stock sync", what: "x", tap: "y", where: "z", status: "not done yet", blockers: ["Turn the switch on."] },
    env: { OPENROUTER_API_KEY: "or-test-key", SETUP_HELP_MODEL: "x/y:free" },
    fetchImpl: async (url, init) => {
      sent = { url, init, body: JSON.parse(init.body) };
      return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: "Flip the switch to On, then tap Run first sync." } }] }) };
    },
  });
  assert.equal(out.source, "model");
  assert.equal(out.answer, "Flip the switch to On, then tap Run first sync.");
  assert.equal(sent.body.model, "x/y:free");
  assert.equal(sent.init.headers.Authorization, "Bearer or-test-key");
  const system = sent.body.messages[0].content;
  assert.match(system, /Never ask for a password/);
  assert.match(system, /Status: not done yet/);
});

test("a model reply that contains a key-shaped string is scrubbed before it is shown", async () => {
  const out = await help.answerHelpQuestion({
    question: "Where do I put the key?",
    env: { OPENROUTER_API_KEY: "or-test-key" },
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content: "Use sk-notarealkey0000000000 in the field." } }] }) }),
  });
  assert.equal(out.source, "model");
  assert.ok(!out.answer.includes("sk-notarealkey0000000000"));
  assert.match(out.answer, /\[hidden\]/);
});

test("a malformed model reply falls back to the FAQ and never throws", async () => {
  const out = await help.answerHelpQuestion({
    question: "How do I connect eBay?",
    env: { OPENROUTER_API_KEY: "or-test-key" },
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ unexpected: true }) }),
  });
  assert.equal(out.source, "fallback");
  assert.equal(out.helpAvailable, true);
  assert.match(out.answer, /Connected accounts/);
});

test("a secret question is refused before any model call", async () => {
  let called = false;
  const out = await help.answerHelpQuestion({
    question: "password: hunter22xx",
    env: { OPENROUTER_API_KEY: "or-test-key" },
    fetchImpl: async () => {
      called = true;
      return { ok: true, json: async () => ({}) };
    },
  });
  assert.equal(out.source, "refused");
  assert.equal(called, false);
});

test("scrubAnswer caps the length of a reply", () => {
  assert.ok(help.scrubAnswer("a".repeat(5000)).length <= 1200);
});

// ---------- service (ties checks, progress and help together) ----------

function fakeStore(initial = {}) {
  const saved = [];
  const settings = { enabled: initial.enabled || false };
  const progress = initial.progress || {};
  const store = {
    saved,
    settings,
    async getAutoSyncEnabled() {
      return settings.enabled;
    },
    async setAutoSyncEnabled(_env, _t, enabled) {
      settings.enabled = enabled;
    },
    async getLastSuccessfulSyncAt() {
      return initial.lastSyncAt || null;
    },
    async hasManualProduct() {
      return Boolean(initial.manual);
    },
    async hasLivePublish() {
      return Boolean(initial.publish);
    },
    async hasOrders() {
      return Boolean(initial.orders);
    },
    async loadProgress() {
      return progress;
    },
    async saveProgress(_env, _t, _u, changes) {
      saved.push(...changes);
    },
    async recordOrdersViewed(_env, _t, _u, nowIso) {
      store.viewedAt = nowIso;
      progress.see_sales = { viewedAt: nowIso };
    },
  };
  return store;
}

const sess = { userId: "user-1", tenantId: "tenant-1", accessToken: "t" };

test("service.getGuideState: saves progress only for steps that passed, and reports the real state", async () => {
  const store = fakeStore();
  const state = await service.getGuideState(sess, {
    env: {},
    store,
    probeSites: async () => [ebayConnected],
    now: () => "2026-12-17T12:00:00.000Z",
  });
  assert.equal(state.steps.length, 10);
  assert.equal(state.steps[0].done, true);
  assert.equal(state.steps[1].done, true);
  assert.equal(state.steps[2].done, false);
  assert.deepEqual(store.saved.map((c) => c.stepId), ["account", "connect_sites"]);
  assert.equal(state.helpAvailable, false);
});

test("service.setAutoSync: refuses to switch on without a connected sync site", async () => {
  const store = fakeStore();
  await assert.rejects(
    () => service.setAutoSync(sess, true, { env: {}, store, probeSites: async () => [etsyNotConnected], now: () => "t" }),
    (err) => err.statusCode === 409 && /Connect eBay or Shopify first/.test(err.message),
  );
  assert.equal(store.settings.enabled, false);
});

test("service.setAutoSync: switches on once eBay is really connected, and turning off is always allowed", async () => {
  const store = fakeStore();
  const deps = { env: {}, store, probeSites: async () => [ebayConnected], now: () => "t" };
  const on = await service.setAutoSync(sess, true, deps);
  assert.equal(store.settings.enabled, true);
  assert.equal(on.autoSync.enabled, true);
  await service.setAutoSync(sess, false, { ...deps, probeSites: async () => [] });
  assert.equal(store.settings.enabled, false);
});

test("service.recordOrdersViewed: opening Orders from the guide completes the sales step", async () => {
  const store = fakeStore();
  const state = await service.recordOrdersViewed(sess, { env: {}, store, probeSites: async () => [], now: () => "2026-12-17T13:00:00.000Z" });
  assert.equal(store.viewedAt, "2026-12-17T13:00:00.000Z");
  assert.equal(state.steps.find((s) => s.id === "see_sales").done, true);
});

test("service.answerHelp: uses the current step and its real status for context", async () => {
  const store = fakeStore();
  let sent = null;
  const out = await service.answerHelp(sess, { question: "What do I do now?" }, {
    env: { OPENROUTER_API_KEY: "k" },
    store,
    probeSites: async () => [],
    now: () => "t",
    fetchImpl: async (url, init) => {
      sent = JSON.parse(init.body);
      return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: "Sign in first." } }] }) };
    },
  });
  assert.equal(out.source, "model");
  // Signed in means the account step is done, so the current step is the next one.
  assert.match(sent.messages[0].content, /Current step: Connect each selling site/);
  assert.match(sent.messages[0].content, /Status: not done yet/);
});

// ---------- first sync from the guide ----------

function trialStoreWith(used) {
  const rows = Array.from({ length: used }, () => ({ kind: "draft" }));
  return {
    rows,
    async getTenantPlan() {
      return "trial";
    },
    async countActions() {
      return rows.length;
    },
    async insertAction(_env, row) {
      rows.push({ kind: row.kind });
      return row;
    },
  };
}

test("service.runFirstSync: refuses until eBay is really connected, and charges nothing", async () => {
  let ran = false;
  const trialStore = trialStoreWith(0);
  await assert.rejects(
    () => service.runFirstSync(sess, {
      env: {},
      store: fakeStore(),
      trialStore,
      probeSites: async () => [etsyNotConnected],
      syncRunners: {
        ebay: async () => {
          ran = true;
        },
      },
    }),
    (err) => err.statusCode === 409 && /Connect eBay or Shopify first/.test(err.message),
  );
  assert.equal(ran, false);
  assert.equal(trialStore.rows.length, 0);
});

test("service.runFirstSync: runs the sync once and records one trial action after it succeeds", async () => {
  const trialStore = trialStoreWith(0);
  let calls = [];
  const out = await service.runFirstSync(sess, {
    env: {},
    store: fakeStore({ enabled: true }),
    trialStore,
    probeSites: async () => [ebayConnected],
    now: () => "t",
    syncRunners: {
      ebay: async (args) => {
        calls.push(args);
        return { itemsSeen: 3, created: 2, updated: 1, errors: [] };
      },
    },
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].tenantId, "tenant-1");
  assert.equal(calls[0].dryRun, false);
  assert.equal(out.message, "Synced 2 new and updated 1 existing products from eBay");
  assert.equal(out.trial.used, 1);
  assert.equal(trialStore.rows.length, 1);
});

test("service.runFirstSync: a failed sync is not charged to the trial", async () => {
  const trialStore = trialStoreWith(0);
  await assert.rejects(
    () => service.runFirstSync(sess, {
      env: {},
      store: fakeStore(),
      trialStore,
      probeSites: async () => [ebayConnected],
      runSync: async () => {
        const err = new Error("Failed to fetch eBay inventory");
        err.statusCode = 502;
        throw err;
      },
    }),
    (err) => err.statusCode === 502,
  );
  assert.equal(trialStore.rows.length, 0);
});

test("service.runFirstSync: an exhausted trial stops the sync before it starts", async () => {
  let ran = false;
  const trialStore = trialStoreWith(10);
  await assert.rejects(
    () => service.runFirstSync(sess, {
      env: {},
      store: fakeStore(),
      trialStore,
      probeSites: async () => [ebayConnected],
      syncRunners: {
        ebay: async () => {
          ran = true;
        },
      },
    }),
    (err) => err.name === "TrialExhaustedError" && err.statusCode === 402,
  );
  assert.equal(ran, false);
  assert.equal(trialStore.rows.length, 10);
});

// ---------- Empire OS, partner integrations and monitor checks ----------
const { readEmpireSetupChecks } = require("../lib/setupGuide/empireChecks");

test("Whatnot and Pinterest setup steps require real connected checks", () => {
  assert.equal(checks.checkWhatnotSetup(facts({ setupChecks: { whatnot: { status: "not_connected" } } })).done, false);
  assert.equal(checks.checkWhatnotSetup(facts({ setupChecks: { whatnot: { status: "connected" } } })).done, true);
  assert.equal(checks.checkPinterestSetup(facts({ setupChecks: { pinterest: { status: "error" } } })).done, false);
  assert.equal(checks.checkPinterestSetup(facts({ setupChecks: { pinterest: { status: "connected" } } })).done, true);
});

test("Empire route setup reports key presence and migration state without exposing key values", async () => {
  const secretEnv = { SUPABASE_URL: "https://db.test", SUPABASE_SERVICE_ROLE_KEY: "service-never-return", EMPIRE_SHARED_KEY: "shared-never-return", EMPIRE_EDIT_KEY: "edit-never-return", EMPIRE_BOSSLISTERS_BUDDY_KEY: "buddy-never-return" };
  const restImpl = async (_env, method, route) => {
    assert.equal(method, "GET");
    if (route.includes("202612250001")) return [{ version: "202612250001" }];
    if (route.includes("connection_monitor_runs") && route.includes("select=id")) return [{ id: "run-1" }];
    if (route.includes("stock_sync_schedule")) return [{ id: true }];
    if (route.includes("connection_monitor_runs")) return [{ status: "ok", checked: 3, warnings: 0, finished_at: "2026-12-18T11:30:00.000Z" }];
    throw new Error("unknown query");
  };
  const setup = await readEmpireSetupChecks({ tenantId: "tenant-1" }, [{ id: "whatnot", status: "connected" }], {
    env: secretEnv, restImpl, now: Date.parse("2026-12-18T12:00:00.000Z"), scheduleConfigured: true,
    pinterestApi: {
      getPinterestCredentials: async () => ({ token: "private" }),
      refreshPinterestCredentialsIfNeeded: async () => ({ accessToken: "private" }),
      pinterestEnvironment: () => ({ mode: "standard" }),
      pinterestProfile: async () => ({ id: "profile-private" }),
    },
  });
  assert.equal(setup.whatnot.status, "connected");
  assert.equal(setup.pinterest.status, "connected");
  assert.deepEqual(setup.empire.keys, { shared: true, edit: true, buddy: true });
  assert.equal(setup.empire.migration202612180001.applied, true);
  assert.equal(setup.empire.empireRoutesMigration.applied, true);
  assert.equal(setup.connectionMonitor.healthy, true);
  const serialized = JSON.stringify(setup);
  for (const value of Object.values(secretEnv).filter((value) => value.includes("never-return"))) assert.equal(serialized.includes(value), false);
  assert.equal(serialized.includes("profile-private"), false);
});

test("guide never marks Empire routes or the connection monitor done on unknown checks", () => {
  const unknown = checks.evaluateSteps(facts({ signedIn: true, setupChecks: checks.emptyFacts().setupChecks }));
  assert.equal(unknown.steps.find((step) => step.id === "empire_routes").done, false);
  assert.equal(unknown.steps.find((step) => step.id === "connection_monitor").done, false);
  assert.ok(unknown.steps.find((step) => step.id === "empire_routes").blockers.length >= 4);
});

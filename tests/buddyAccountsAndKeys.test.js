"use strict";
// Fake-client tests for Step 4/5 Accounts & Keys Buddy tools:
//   - connected_accounts_status (all accounts + single-channel live test)
//   - signin_checklist (Connections screen + Sign-in Hub checklist, check, check_all)
//   - reconnect_account (autoReconnect refresh + human browser sign-in link handoff)
//   - pinterest_boards (list, select by id/name, Confirm-gated create)
//   - key_keeper_alerts (Connection Keeper + expiry + key names only + live Checker)
//   - propose_disconnect_account (Confirm-gated disconnect for marketplace/Pinterest/social)
//
// Zero real network calls, zero real Supabase/OAuth/Pinterest calls, zero passwords
// or real tokens anywhere in test inputs or assertions.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { loadTsModule } = require("../scripts/helpers/load-ts");

const auth = require("../lib/requireSession");
const pinterestTenant = require("../lib/pinterestTenant");
const supabaseCredentials = require("../lib/supabaseCredentials");
const { resolvePage } = require("../lib/buddy/navigation");
const { checkedLabel, plainData } = require("../lib/buddy/turnData");
const { detectSecretInput, stripSecrets, HUMAN_STEP_NOTE } = require("../lib/buddy/accounts");
const tools = loadTsModule("lib/buddy/tools.ts");
const phoneCommand = loadTsModule("lib/assistant/phoneCommand.ts");

const NOW_MS = Date.parse("2026-12-23T18:00:00.000Z");

function makeTempEnv(t) {
  const prevEnv = { ...process.env };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "buddy-accounts-test-"));
  process.env.DATA_DIR = path.join(dir, "data");
  process.env.BUDDY_CHAT_DIR = path.join(dir, "buddy-chat");
  t.after(() => {
    process.env = prevEnv;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

function makeFakeDeps(overrides = {}) {
  const savedSiteStatuses = [];
  const selectedBoards = [];
  const refreshCalls = [];
  const channelTests = [];

  const health = {
    checks: [
      {
        id: "ebay",
        label: "eBay",
        status: "ok",
        detail: "Live account check passed; refresh was performed when needed.",
        actionUrl: "/connected-accounts?connect=ebay",
        scheduledCheckedAt: "2026-12-23T17:30:00.000Z",
      },
      {
        id: "etsy",
        label: "Etsy",
        status: "not_used",
        notUsed: true,
        detail: "Etsy is not used for this workspace.",
        actionUrl: "/connected-accounts",
      },
      {
        id: "amazon",
        label: "Amazon Seller Central",
        status: "not_used",
        notUsed: true,
        detail: "Amazon Seller Central is not used for this workspace.",
        actionUrl: "/connected-accounts",
      },
      {
        id: "tiktok-shop",
        label: "TikTok Shop",
        status: "not_used",
        notUsed: true,
        detail: "TikTok Shop is not used for this workspace.",
        actionUrl: "/connected-accounts",
      },
      {
        id: "shopify",
        label: "Shopify",
        status: "ok",
        detail: "Live account check passed.",
        actionUrl: "/connected-accounts?connect=shopify",
        scheduledCheckedAt: "2026-12-23T17:30:00.000Z",
      },
      {
        id: "whatnot-account",
        label: "Whatnot account",
        status: "ok",
        detail: "Live Seller API account check passed.",
        actionUrl: "/connected-accounts",
      },
      {
        id: "facebook",
        label: "Facebook Marketplace",
        status: "ok",
        detail: "Required credentials are configured.",
        actionUrl: "/connected-accounts",
      },
      {
        id: "bonanza",
        label: "Bonanza",
        status: "missing_key",
        detail: "Add BONANZA_DEV_ID and BONANZA_CERT_ID in the server's secret settings.",
        actionUrl: "/connected-accounts",
      },
      {
        id: "social-youtube",
        label: "YouTube social account",
        status: "expired",
        detail: "Authorization expired or was revoked. Reconnect this social account.",
        actionUrl: "/connected-accounts?connect=social-youtube",
        scheduledCheckedAt: "2026-12-23T12:00:00.000Z",
      },
      {
        id: "social-tiktok",
        label: "TikTok social account",
        status: "ok",
        detail: "Live profile check passed.",
        actionUrl: "/connected-accounts?connect=social-tiktok",
        scheduledCheckedAt: "2026-12-23T17:40:00.000Z",
      },
    ],
    cards: [
      {
        id: "social-youtube",
        label: "YouTube social account",
        status: "expired",
        text: "YouTube social account: Reconnect this account to renew its authorization.",
        oauth: { kind: "social", platform: "youtube" },
      },
    ],
    alerts: [
      {
        id: "social-youtube",
        label: "YouTube social account",
        status: "expired",
        text: "YouTube social account: Reconnect this account to renew its authorization.",
        reconnectUrl: "/connected-accounts?connect=social-youtube",
      },
    ],
  };

  const proof = {
    lastPosts: {
      ebay: {
        postedAt: "2026-12-22T15:00:00.000Z",
        url: "https://www.ebay.com/itm/123456789012",
        title: "Vintage Brass Lamp",
        kind: "listing",
      },
      pinterest: {
        postedAt: "2026-12-21T10:00:00.000Z",
        url: "https://www.pinterest.com/pin/987654321/",
        title: "Vintage Brass Lamp",
        kind: "post",
      },
    },
    tokenExpiry: {
      "social-tiktok": {
        expiresAt: "2026-12-25T18:00:00.000Z",
        daysLeft: 2,
        expiringSoon: true,
        expired: false,
      },
    },
  };

  const hubSites = [
    {
      id: "ebay",
      name: "eBay",
      group: "marketplace",
      loginUrl: "https://signin.ebay.com/",
      status: "signed_in",
      lastChecked: "2026-12-23T17:00:00.000Z",
    },
    {
      id: "youtube",
      name: "YouTube",
      group: "social",
      loginUrl: "https://accounts.google.com/",
      status: "signed_out",
      lastChecked: "2026-12-23T16:00:00.000Z",
    },
    {
      id: "shelfline",
      name: "Shelfline",
      group: "other",
      loginUrl: "check",
      status: "never_checked",
      lastChecked: null,
    },
  ];

  const deps = {
    now: () => NOW_MS,
    listProducts: async () => [],
    listOrders: async () => [],
    getConnectionHealth: async () => health,
    loadConnectionProof: async () => proof,
    listSocialAccountStatuses: async () => [
      { id: "youtube", status: "expired", detail: "YouTube login expired.", identifier: "@shop-yt" },
      { id: "tiktok", status: "working", detail: "TikTok key works.", identifier: "@shop-tt", daysLeft: 2 },
      { id: "instagram", status: "working", detail: "Instagram key works.", identifier: "@shop-ig" },
    ],
    getPinterestStatusSummary: async () => ({
      status: "connected",
      accountIdentifier: "@shop-pins",
      selectedBoardId: "board-101",
      selectedBoardName: "Vintage Finds",
      detail: "Pinterest is connected (board: Vintage Finds).",
    }),
    testChannelConnection: async (channel) => {
      channelTests.push(channel);
      if (channel === "facebook") {
        return { status: "connected", detail: "Facebook Page live check passed." };
      }
      return { status: "connected", detail: `${channel} live check passed.` };
    },
    autoReconnectRefresh: async (opts) => {
      refreshCalls.push(opts);
      return {
        fixed: [{ platform: "ebay", label: "eBay", reason: "scheduled refresh before expiry" }],
        consent: [
          {
            platform: "social-youtube",
            label: "YouTube",
            reason: "revoked authorization — reconnect needed",
            reconnectUrl: "/connected-accounts?connect=social-youtube",
          },
        ],
        expiring: [
          {
            platform: "social-tiktok",
            label: "TikTok",
            daysLeft: 2,
            expiresAt: "2026-12-25T18:00:00.000Z",
            reason: "TikTok login expires in 2 days",
            reconnectUrl: "/connected-accounts?connect=social-tiktok",
          },
        ],
        transient: [],
        skipped: [],
      };
    },
    listSigninSites: async () => hubSites,
    getSigninSite: async (siteId) => hubSites.find((s) => s.id === siteId) || null,
    checkSigninSite: async (site) => ({
      status: site.id === "youtube" ? "signed_out" : "signed_in",
      detail: site.id === "youtube" ? "Sign-in page detected." : "Signed in.",
    }),
    saveSigninSiteStatus: async (siteId, status) => {
      const saved = { id: siteId, status, lastChecked: new Date(NOW_MS).toISOString() };
      savedSiteStatuses.push(saved);
      return saved;
    },
    signinCheckPaceMs: 0,
    listPinterestBoards: async () => ({
      connected: true,
      selectedBoardId: "board-101",
      selectedBoardName: "Vintage Finds",
      boards: [
        { id: "board-101", name: "Vintage Finds", description: "Old treasures", privacy: "PUBLIC" },
        { id: "board-202", name: "Trading Cards", description: "Sports and TCG", privacy: "PUBLIC" },
        { id: "board-203", name: "Trading Cards Graded", description: "Slabs", privacy: "PUBLIC" },
      ],
    }),
    selectPinterestBoard: async (boardId) => {
      selectedBoards.push(boardId);
      const names = {
        "board-101": "Vintage Finds",
        "board-202": "Trading Cards",
        "board-203": "Trading Cards Graded",
      };
      return { ok: true, selectedBoardId: boardId, boardName: names[boardId] || null };
    },
    readKeyKeeperAlerts: async () => [
      {
        id: "keeper-social-youtube-expired",
        checkId: "social-youtube",
        status: "expired",
        label: "YouTube social account",
        text: "YouTube social account: Reconnect this account to renew its authorization.",
        reconnectUrl: "/connected-accounts?connect=social-youtube",
        checkedAt: "2026-12-23T12:00:00.000Z",
      },
      {
        id: "keeper-amazon-missing_key",
        checkId: "amazon",
        status: "missing_key",
        label: "Amazon Seller Central account",
        text: "Unused account should be filtered out.",
        reconnectUrl: "/connected-accounts",
        checkedAt: "2026-12-23T12:00:00.000Z",
      },
    ],
    runConnectionChecker: async () => ({
      lastRunAt: "2026-12-23T18:00:00.000Z",
      stoppedWarning: false,
      warning: null,
      results: [
        { id: "channel:ebay", name: "eBay", status: "working", detail: "Live read-only account check passed." },
        {
          id: "social:youtube",
          name: "YouTube",
          status: "broken",
          detail: "YouTube login expired.",
          actionUrl: "/connected-accounts?connect=social-youtube",
        },
      ],
      warnings: [],
    }),
    ...overrides,
  };

  return { deps, savedSiteStatuses, selectedBoards, refreshCalls, channelTests };
}

function loadConfirmHandler() {
  const confirmPath = require.resolve("../pages/api/buddy/confirm.ts");
  delete require.cache[confirmPath];
  const handler = require(confirmPath).default;
  return async (body, headers = {}) => {
    const res = {
      statusCode: 200,
      setHeader() {},
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(payload) {
        this.body = payload;
        return this;
      },
    };
    await handler({ method: "POST", body, headers }, res);
    return res;
  };
}

test("connected_accounts_status shows every account, last real post proof, expiring warning, and marks unused sites not_used", async () => {
  const { deps, channelTests } = makeFakeDeps();
  const out = await tools.runTool("connected_accounts_status", {}, deps);
  const res = out.result;

  assert.equal(out.action, undefined);
  assert.ok(Array.isArray(res.accounts) && res.accounts.length >= 14);
  assert.equal(out.links?.[0]?.path, "/connected-accounts");

  const byId = Object.fromEntries(res.accounts.map((a) => [a.id, a]));
  assert.equal(byId.ebay.status, "working");
  assert.equal(byId.ebay.lastPost.url, "https://www.ebay.com/itm/123456789012");
  assert.equal(byId.pinterest.status, "working");
  assert.equal(byId.pinterest.selectedBoardName, "Vintage Finds");
  assert.equal(byId["social-tiktok"].status, "expiring_soon");
  assert.equal(byId["social-tiktok"].daysLeft, 2);
  assert.equal(byId["social-youtube"].status, "needs_one_tap");
  assert.equal(byId["social-youtube"].reconnectUrl, "/key-station?site=social-youtube&mode=reconnect");

  for (const unusedId of ["amazon", "etsy", "tiktok-shop"]) {
    assert.equal(byId[unusedId].status, "not_used", `${unusedId} must be marked not_used`);
    assert.equal(byId[unusedId].canConnect, false);
  }

  // Single-channel live tests reuse the same connector check as /api/channels/test and /api/channels/facebook/test.
  const fbOut = await tools.runTool("connected_accounts_status", { channel: "facebook" }, deps);
  assert.equal(fbOut.result.status, "working");
  const ebayOut = await tools.runTool("connected_accounts_status", { channel: "ebay" }, deps);
  assert.equal(ebayOut.result.status, "working");
  assert.deepEqual(channelTests, ["facebook", "ebay"]);

  // Unused channel test returns not_used without calling connector.
  const amzOut = await tools.runTool("connected_accounts_status", { channel: "amazon" }, deps);
  assert.equal(amzOut.result.status, "not_used");
  assert.equal(channelTests.length, 2);
});

test("signin_checklist returns Connections + Sign-in Hub checklists and runs single and full site checks", async () => {
  const { deps, savedSiteStatuses } = makeFakeDeps();

  const listOut = await tools.runTool("signin_checklist", {}, deps);
  assert.ok(Array.isArray(listOut.result.connectionsChecklist));
  assert.ok(Array.isArray(listOut.result.signinHubSites));
  assert.equal(listOut.result.signinHubSites.length, 3);
  assert.ok(listOut.result.needsSignIn.some((item) => item.id === "social-youtube"));
  assert.equal(listOut.result.humanStepNote, HUMAN_STEP_NOTE);
  assert.ok(listOut.links.some((l) => l.path === "/connected-accounts"));
  assert.ok(listOut.links.some((l) => l.path === "/signin"));

  // Check one site (/api/signin/check path)
  const checkOne = await tools.runTool("signin_checklist", { action: "check", siteId: "youtube" }, deps);
  assert.equal(checkOne.result.siteId, "youtube");
  assert.equal(checkOne.result.status, "signed_out");
  assert.equal(checkOne.result.signInUrl, "https://accounts.google.com/");
  assert.equal(checkOne.result.humanStepNote, HUMAN_STEP_NOTE);
  assert.equal(savedSiteStatuses.length, 1);

  // Check all sites (/api/signin/check-all path)
  const checkAll = await tools.runTool("signin_checklist", { action: "check_all" }, deps);
  assert.equal(checkAll.result.checked, 3);
  assert.equal(checkAll.result.signedIn, 2);
  assert.equal(checkAll.result.signedOut, 1);
  assert.equal(savedSiteStatuses.length, 4);
});

test("reconnect_account runs server auto-reconnect and only hands Joshua the sign-in link for human browser sign-in", async () => {
  const { deps, refreshCalls } = makeFakeDeps();

  // Auto-refresh across accounts
  const refreshOut = await tools.runTool("reconnect_account", { platform: "all" }, deps);
  assert.equal(refreshCalls.length, 1);
  assert.equal(refreshOut.result.fixed.length, 1);
  assert.equal(refreshOut.result.needsHumanSignIn.length, 1);
  assert.equal(refreshOut.result.needsHumanSignIn[0].signInUrl, "/key-station?site=social-youtube&mode=reconnect");
  assert.equal(refreshOut.result.humanStepNote, HUMAN_STEP_NOTE);
  assert.ok(refreshOut.links.some((l) => l.path === "/key-station?site=social-youtube&mode=reconnect"));

  // Targeted platform refresh passes scoped filter to autoReconnect
  await tools.runTool("reconnect_account", { platform: "pinterest" }, deps);
  assert.deepEqual(refreshCalls[1], { platforms: [], socialPlatforms: ["pinterest"] });

  await tools.runTool("reconnect_account", { platform: "ebay" }, deps);
  assert.deepEqual(refreshCalls[2], { platforms: ["ebay"], socialPlatforms: [] });

  // Browser sign-in link mode hands link ONLY, does not call refresh
  const linkOnly = await tools.runTool("reconnect_account", { platform: "youtube", mode: "link" }, deps);
  assert.equal(refreshCalls.length, 3);
  assert.equal(linkOnly.result.needsHumanSignIn, true);
  assert.equal(linkOnly.result.signInUrl, "/key-station?site=social-youtube&mode=reconnect");
  assert.equal(linkOnly.result.humanStepNote, HUMAN_STEP_NOTE);

  // Whatnot & Facebook Marketplace hand /connected-accounts link (never ask for tokens in chat)
  const whatnotOut = await tools.runTool("reconnect_account", { platform: "whatnot" }, deps);
  assert.equal(whatnotOut.result.needsHumanSignIn, true);
  assert.equal(whatnotOut.result.signInUrl, "/connected-accounts");
  assert.match(whatnotOut.result.detail, /never paste tokens into chat/i);

  // Unused marketplace stays not_used
  const etsyOut = await tools.runTool("reconnect_account", { platform: "etsy" }, deps);
  assert.equal(etsyOut.result.status, "not_used");
});

test("pinterest_boards lists boards, selects by name or id locally, and gates creating a new board behind Confirm", async () => {
  const { deps, selectedBoards } = makeFakeDeps();

  const listOut = await tools.runTool("pinterest_boards", { action: "list" }, deps);
  assert.equal(listOut.result.connected, true);
  assert.equal(listOut.result.selectedBoardId, "board-101");
  assert.equal(listOut.result.boards.length, 3);

  // Select by exact board name
  const pickExact = await tools.runTool("pinterest_boards", { action: "select", boardName: "Trading Cards" }, deps);
  assert.equal(pickExact.result.ok, true);
  assert.equal(pickExact.result.selectedBoardId, "board-202");
  assert.equal(pickExact.result.boardName, "Trading Cards");
  assert.equal(pickExact.action, undefined);
  assert.deepEqual(selectedBoards, ["board-202"]);

  // Ambiguous partial name asks for clarification instead of guessing
  const ambiguous = await tools.runTool("pinterest_boards", { action: "select", boardName: "Trading" }, deps);
  assert.match(ambiguous.result.error, /More than one Pinterest board matched/i);
  assert.equal(selectedBoards.length, 1);

  // Create board prepares ONE Confirm card (never creates without Confirm)
  const createOut = await tools.runTool(
    "pinterest_boards",
    { action: "create", name: "Diecast Cars", description: "Hot Wheels and Matchbox" },
    deps,
  );
  assert.equal(createOut.action?.type, "pinterest_create_board");
  assert.equal(createOut.action?.name, "Diecast Cars");

  // Disconnected Pinterest hands the connect link
  const disconnectedDeps = makeFakeDeps({
    listPinterestBoards: async () => ({ connected: false, boards: [], selectedBoardId: null }),
  }).deps;
  const disOut = await tools.runTool("pinterest_boards", {}, disconnectedDeps);
  assert.equal(disOut.result.connected, false);
  assert.equal(disOut.result.signInUrl, "/key-station?site=pinterest&mode=reconnect");
});

test("key_keeper_alerts reads Connection Keeper + key names only (no values), excludes unused sites, and runs live Checker", async () => {
  const { deps } = makeFakeDeps();

  const readOut = await tools.runTool("key_keeper_alerts", {}, deps);
  assert.ok(readOut.result.accountAlerts.some((a) => a.id === "social-youtube"));
  assert.ok(readOut.result.expiringSoon.some((e) => e.id === "social-tiktok" && e.daysLeft === 2));
  assert.ok(readOut.result.missingKeyAlerts.some((a) => a.id === "bonanza" && /BONANZA_DEV_ID/.test(a.text)));
  // Unused platforms must never appear as broken alerts
  assert.equal(
    readOut.result.alerts.some((a) => ["amazon", "etsy", "tiktok-shop"].includes(a.id)),
    false,
  );

  // Live Checker pass (/api/checker)
  const checkerOut = await tools.runTool("key_keeper_alerts", { action: "run_checker" }, deps);
  assert.equal(checkerOut.result.ok, true);
  assert.equal(checkerOut.result.brokenCount, 1);
  assert.equal(checkerOut.result.broken[0].id, "social:youtube");
});

test("propose_disconnect_account requires Confirm, rejects env-only sites, and Confirm executes via fake clients", async (t) => {
  makeTempEnv(t);
  const { deps } = makeFakeDeps();

  // Propose disconnecting eBay -> Confirm card only
  const ebayProp = await tools.runTool("propose_disconnect_account", { platform: "ebay" }, deps);
  assert.equal(ebayProp.action?.type, "disconnect_account");
  assert.equal(ebayProp.action?.kind, "marketplace");
  assert.equal(ebayProp.action?.platform, "ebay");

  // Propose disconnecting Pinterest -> Confirm card only
  const pinProp = await tools.runTool("propose_disconnect_account", { platform: "pinterest" }, deps);
  assert.equal(pinProp.action?.type, "disconnect_account");
  assert.equal(pinProp.action?.kind, "pinterest");

  // Propose disconnecting YouTube -> social Confirm card
  const ytProp = await tools.runTool("propose_disconnect_account", { platform: "youtube" }, deps);
  assert.equal(ytProp.action?.type, "disconnect_account");
  assert.equal(ytProp.action?.kind, "social");
  assert.equal(ytProp.action?.platform, "youtube");

  // Paste-once key channels (Facebook Marketplace, Bonanza) cannot be disconnected from chat;
  // Key Keeper Step 5 moved them from env-only to Add key + secure vault.
  const bonanzaProp = await tools.runTool("propose_disconnect_account", { platform: "bonanza" }, deps);
  assert.equal(bonanzaProp.action, undefined);
  assert.match(bonanzaProp.result.error, /Add key|secure vault/i);

  // Phone commandMode rejects disconnect_account and pinterest_create_board
  assert.equal(phoneCommand.isPhoneCommandAction("disconnect_account"), false);
  assert.equal(phoneCommand.isPhoneCommandAction("pinterest_create_board"), false);

  // Confirm handler execution with fake session & fake client methods
  const origRequireSession = auth.requireSession;
  const origRequireOwner = auth.requireOwnerSession;
  const origDeletePin = pinterestTenant.deletePinterestCredentials;
  const origDeleteSocial = supabaseCredentials.deleteSocialMediaCredentials;
  const origFetch = global.fetch;
  const envKeys = ["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "SECRET_KEY", "PINTEREST_API_ENV"];
  const originalEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));

  const calls = [];
  auth.requireSession = async () => ({ tenantId: "t1", userId: "u1", role: "owner" });
  auth.requireOwnerSession = async () => ({ tenantId: "t1", userId: "u1", role: "owner" });
  pinterestTenant.deletePinterestCredentials = async (tenantId) => {
    calls.push(["deletePinterest", tenantId]);
  };
  process.env.SUPABASE_URL = "https://db.test";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "fixture";
  process.env.SECRET_KEY = "fixture";
  process.env.PINTEREST_API_ENV = "standard";
  const credentials = { accessToken: "fixture", expiresAt: Date.now() + 10 * 86400000, scopes: ["boards:read", "boards:write", "pins:read", "pins:write"], apiEnvironment: "standard" };
  const encrypted = require("../lib/tokenManager").encryptToken(JSON.stringify(credentials), process.env.SECRET_KEY);
  supabaseCredentials.deleteSocialMediaCredentials = async (_env, userId, platform) => {
    calls.push(["deleteSocial", userId, platform]);
  };
  global.fetch = async (url, opts) => {
    const href = String(url);
    if (href.includes("/pinterest_connections?")) return { ok: true, status: 200, json: async () => [{ tenant_id: "t1", connected_by: "u1", encrypted_credentials: encrypted, scopes: credentials.scopes.join(","), api_environment: "standard" }] };
    if (!href.includes("/api/activity")) {
      calls.push(["fetch", href, opts?.method || "GET"]);
    }
    if (href.includes("/boards")) {
      return {
        ok: true,
        status: 201,
        json: async () => ({ id: "board-999", name: "Diecast Cars", description: "Hot Wheels", privacy: "PUBLIC" }),
      };
    }
    return { ok: true, status: 200, json: async () => true };
  };

  t.after(() => {
    auth.requireSession = origRequireSession;
    auth.requireOwnerSession = origRequireOwner;
    pinterestTenant.deletePinterestCredentials = origDeletePin;
    supabaseCredentials.deleteSocialMediaCredentials = origDeleteSocial;
    global.fetch = origFetch;
    for (const key of envKeys) {
      if (originalEnv[key] === undefined) delete process.env[key];
      else process.env[key] = originalEnv[key];
    }
  });

  const postConfirm = loadConfirmHandler();

  // Phone commandMode blocked with 403
  const phoneBlocked = await postConfirm({ commandMode: true, action: pinProp.action });
  assert.equal(phoneBlocked.statusCode, 403);

  // Pinterest disconnect confirm
  const pinRes = await postConfirm({ action: pinProp.action });
  assert.equal(pinRes.statusCode, 200);
  assert.equal(pinRes.body.ok, true);

  // Social disconnect confirm
  const ytRes = await postConfirm({ action: ytProp.action });
  assert.equal(ytRes.statusCode, 200);
  assert.equal(ytRes.body.ok, true);

  // Pinterest create board confirm
  const createRes = await postConfirm({
    action: { type: "pinterest_create_board", name: "Diecast Cars", description: "Hot Wheels" },
  });
  assert.equal(createRes.statusCode, 200, JSON.stringify(createRes.body));
  assert.equal(createRes.body.ok, true);
  assert.equal(createRes.body.board.id, "board-999");

  assert.deepEqual(calls[0], ["deletePinterest", "t1"]);
  assert.deepEqual(calls[1], ["deleteSocial", "u1", "youtube"]);
  assert.equal(calls[2][0], "fetch");
  assert.match(calls[2][1], /\/boards$/);
});

test("security guard: refuses passwords, codes, and CAPTCHAs in args and strips any credential-named fields from outputs", async () => {
  const { deps } = makeFakeDeps({
    testChannelConnection: async () => ({
      status: "connected",
      detail: "Connected cleanly.",
      accessToken: "should-never-surface",
      refreshToken: "should-never-surface",
      password: "should-never-surface",
    }),
  });

  for (const toolName of [
    "connected_accounts_status",
    "signin_checklist",
    "reconnect_account",
    "pinterest_boards",
    "key_keeper_alerts",
    "propose_disconnect_account",
  ]) {
    const blockedPw = await tools.runTool(toolName, { password: "redacted-human-input" }, deps);
    assert.equal(blockedPw.result.error, HUMAN_STEP_NOTE, `${toolName} must refuse password input`);
    assert.equal(blockedPw.action, undefined);

    const blockedCode = await tools.runTool(toolName, { authCode: "000000" }, deps);
    assert.equal(blockedCode.result.error, HUMAN_STEP_NOTE, `${toolName} must refuse 2FA code input`);

    const blockedCaptcha = await tools.runTool(toolName, { captcha: "human-only" }, deps);
    assert.equal(blockedCaptcha.result.error, HUMAN_STEP_NOTE, `${toolName} must refuse CAPTCHA input`);
  }

  const tested = await tools.runTool("connected_accounts_status", { channel: "ebay" }, deps);
  const serialized = JSON.stringify(tested.result);
  assert.equal(serialized.includes("should-never-surface"), false);
  assert.equal(serialized.includes("accessToken"), false);
  assert.equal(serialized.includes("refreshToken"), false);
  assert.equal(detectSecretInput({ password: "human" }), HUMAN_STEP_NOTE);
  assert.deepEqual(stripSecrets({ ok: true, accessToken: "hidden", nested: { password: "no", label: "eBay" } }), {
    ok: true,
    nested: { label: "eBay" },
  });
});

test("navigation and turnData support /signin, /connected-accounts, and new accounts/keys tools", () => {
  assert.equal(resolvePage("sign in checklist")?.path, "/signin");
  assert.equal(resolvePage("signin")?.path, "/signin");
  assert.equal(resolvePage("connected accounts")?.path, "/connected-accounts");
  assert.equal(resolvePage("connections")?.path, "/connected-accounts");

  assert.equal(checkedLabel("connected_accounts_status", {}, { accounts: [] }), "your connected accounts");
  assert.equal(checkedLabel("signin_checklist", {}, { connectionsChecklist: [] }), "your sign-in checklist");
  assert.equal(checkedLabel("reconnect_account", {}, { fixed: [] }), "your account logins");
  assert.equal(checkedLabel("pinterest_boards", {}, { boards: [] }), "your Pinterest boards");
  assert.equal(checkedLabel("key_keeper_alerts", {}, { alerts: [] }), "Key Keeper alerts");

  const boardText = plainData("pinterest_boards", {
    selectedBoardName: "Vintage Finds",
    boards: [{ id: "board-101", name: "Vintage Finds" }],
  });
  assert.match(boardText, /Vintage Finds/);
});

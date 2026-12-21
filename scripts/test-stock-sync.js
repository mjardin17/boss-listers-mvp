// Stock sync on a schedule: the interval and due rules, the cron secret, the
// per-tenant loop (who runs, who is paused, who fails), the status the
// dashboard shows, the tenant-scoped sync log, and both sync engines. Runs on
// fakes only: no network, no database.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

// The sync service constructor reads these. Placeholder values, never real.
process.env.SUPABASE_URL = process.env.SUPABASE_URL || "https://example.invalid";
process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "test-service-role-placeholder";

const sched = require("../lib/stockSyncScheduler");
const store = require("../lib/stockSyncStore");
const engine = require("../lib/inventorySyncService");

const ROOT = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const MIN = 60_000;
const NOW = Date.parse("2026-12-17T12:00:00.000Z");
const nowDate = () => new Date(NOW);
const minutesAgo = (m) => new Date(NOW - m * MIN).toISOString();

// ---------- interval, due rule, cron secret ----------

test("clampInterval: 5 to 1440 minutes, default 15, junk falls back", () => {
  assert.equal(sched.clampInterval("1"), 5);
  assert.equal(sched.clampInterval(9999), 1440);
  assert.equal(sched.clampInterval("abc"), 15);
  assert.equal(sched.clampInterval(null), 15);
  assert.equal(sched.clampInterval(30), 30);
});

test("isDue: never run is due; a run inside the interval is not; the cron grace is allowed", () => {
  assert.equal(sched.isDue(null, 15, NOW), true);
  assert.equal(sched.isDue(minutesAgo(5), 15, NOW), false);
  assert.equal(sched.isDue(minutesAgo(14), 15, NOW), true, "2-minute tick grace");
  assert.equal(sched.isDue(minutesAgo(31), 30, NOW), true);
  assert.equal(sched.isDue("not a date", 15, NOW), true);
});

test("isValidCronSecret: only the exact secret passes; a missing server secret never passes", () => {
  assert.equal(sched.isValidCronSecret("abc123", "abc123"), true);
  assert.equal(sched.isValidCronSecret("abc124", "abc123"), false);
  assert.equal(sched.isValidCronSecret("", "abc123"), false);
  assert.equal(sched.isValidCronSecret(undefined, "abc123"), false);
  assert.equal(sched.isValidCronSecret("anything", ""), false);
  assert.equal(sched.isValidCronSecret("anything", undefined), false);
});

// ---------- the scheduled pass ----------

function fakeStore({ schedule = { enabled: true, intervalMinutes: 15 }, autoSyncTenants = [], connections = [], runs = {} } = {}) {
  const calls = { listRecentRuns: [] };
  return {
    calls,
    async getSchedule() {
      return schedule;
    },
    async listAutoSyncTenantIds() {
      return autoSyncTenants;
    },
    async listSyncConnections(_env, tenantId = null) {
      return tenantId ? connections.filter((c) => c.tenantId === tenantId) : connections;
    },
    async listRecentRuns(_env, tenantId) {
      calls.listRecentRuns.push(tenantId);
      return runs[tenantId] || [];
    },
    async getAutoSyncEnabled(_env, tenantId) {
      return autoSyncTenants.includes(tenantId);
    },
  };
}

function recordingRunners() {
  const calls = { ebay: [], shopify: [], whatnot: [] };
  return {
    calls,
    runners: {
      ebay: async (args) => {
        calls.ebay.push(args);
        return { itemsSeen: 1, created: 0, updated: 1, errors: [] };
      },
      shopify: async (args) => {
        calls.shopify.push(args);
        return { itemsSeen: 1, created: 1, updated: 0, errors: 0 };
      },
      whatnot: async (args) => {
        calls.whatnot.push(args);
        return { itemsSeen: 1, ordersApplied: 1, errors: 0 };
      },
    },
  };
}

const freeTrial = async () => ({ metered: true, exhausted: false });

test("runDueStockSyncs: no schedule row, or schedule off, runs nothing", async () => {
  const { runners, calls } = recordingRunners();
  const base = { autoSyncTenants: ["t1"], connections: [{ tenantId: "t1", marketplace: "ebay" }] };
  const none = await sched.runDueStockSyncs({ env: {}, store: fakeStore({ ...base, schedule: null }), runners, trialStatusFor: freeTrial, now: nowDate });
  assert.equal(none.skipped, "schedule_unavailable");
  const off = await sched.runDueStockSyncs({ env: {}, store: fakeStore({ ...base, schedule: { enabled: false, intervalMinutes: 15 } }), runners, trialStatusFor: freeTrial, now: nowDate });
  assert.equal(off.skipped, "schedule_off");
  assert.equal(calls.ebay.length + calls.shopify.length, 0);
});

test("runDueStockSyncs can run tenant followers after sync windows, including tenants without a stock-sync connector", async () => {
  const followerTenants = [];
  const out = await sched.runDueStockSyncs({
    env: {},
    store: fakeStore({ autoSyncTenants: ["t1", "t2"], connections: [{ tenantId: "t1", marketplace: "ebay" }] }),
    runners: recordingRunners().runners,
    runFollowers: async (tenantId) => { followerTenants.push(tenantId); },
    trialStatusFor: freeTrial,
    now: nowDate,
  });
  assert.deepEqual(followerTenants, ["t1", "t2"]);
  assert.equal(out.followerPasses, 2);
});

test("runDueStockSyncs: a tenant with automatic sync on and a due eBay connection is synced, as a scheduled run", async () => {
  const { runners, calls } = recordingRunners();
  const out = await sched.runDueStockSyncs({
    env: {},
    store: fakeStore({
      autoSyncTenants: ["t1"],
      connections: [{ tenantId: "t1", marketplace: "ebay" }],
      runs: { t1: [{ marketplace: "ebay", startedAt: minutesAgo(40), status: "success", trigger: "scheduled" }] },
    }),
    runners,
    trialStatusFor: freeTrial,
    now: nowDate,
  });
  assert.equal(calls.ebay.length, 1);
  assert.deepEqual(calls.ebay[0], { tenantId: "t1", userId: null, trigger: "scheduled", attempt: 1 });
  assert.equal(calls.shopify.length, 0, "Shopify is not connected, so it does not run");
  assert.deepEqual({ synced: out.synced, failed: out.failed, notDue: out.notDue }, { synced: 1, failed: 0, notDue: 0 });
});

test("runDueStockSyncs ignores Whatnot unless the tenant engine is explicitly enabled", async () => {
  const calls = [];
  const out = await sched.runDueStockSyncs({
    env: {},
    store: fakeStore({ autoSyncTenants: ["t1"], connections: [{ tenantId: "t1", marketplace: "whatnot" }] }),
    runners: { whatnot: async () => { calls.push("whatnot"); } },
    trialStatusFor: freeTrial,
    now: nowDate,
  });
  assert.deepEqual(calls, []);
  assert.equal(out.checked, 0);
  assert.equal(out.synced, 0);
});

test("runDueStockSyncs: explicitly enabled Whatnot runs after the other connected stock sources", async () => {
  const calls = [];
  const out = await sched.runDueStockSyncs({
    env: { WHATNOT_TENANT_INVENTORY_SYNC_ENABLED: "true" },
    store: fakeStore({ autoSyncTenants: ["t1"], connections: [
      { tenantId: "t1", marketplace: "whatnot" },
      { tenantId: "t1", marketplace: "shopify" },
      { tenantId: "t1", marketplace: "ebay" },
    ] }),
    runners: Object.fromEntries(["ebay", "shopify", "whatnot"].map((site) => [site, async () => { calls.push(site); return {}; }])),
    trialStatusFor: freeTrial,
    now: nowDate,
  });
  assert.deepEqual(calls, ["ebay", "shopify", "whatnot"]);
  assert.equal(out.synced, 3);
  assert.equal(out.checked, 3);
});

test("runDueStockSyncs: a site that ran recently is not run again; a tenant with automatic sync off is skipped", async () => {
  const { runners, calls } = recordingRunners();
  const out = await sched.runDueStockSyncs({
    env: {},
    store: fakeStore({
      autoSyncTenants: ["t1"],
      connections: [
        { tenantId: "t1", marketplace: "ebay" },
        { tenantId: "t2", marketplace: "shopify" },
      ],
      runs: { t1: [{ marketplace: "ebay", startedAt: minutesAgo(3), status: "success", trigger: "scheduled" }] },
    }),
    runners,
    trialStatusFor: freeTrial,
    now: nowDate,
  });
  assert.equal(calls.ebay.length, 0);
  assert.equal(out.notDue, 1);
  assert.equal(calls.shopify.length, 0, "t2 has automatic sync off, so it is not even checked");
});

test("runDueStockSyncs: an exhausted free trial does NOT pause scheduled sync and never reads the trial", async () => {
  const { runners, calls } = recordingRunners();
  let trialReads = 0;
  const out = await sched.runDueStockSyncs({
    env: {},
    store: fakeStore({ autoSyncTenants: ["t1"], connections: [{ tenantId: "t1", marketplace: "ebay" }] }),
    runners,
    trialStatusFor: async () => {
      trialReads += 1;
      return { metered: true, exhausted: true };
    },
    now: nowDate,
  });
  assert.equal(calls.ebay.length, 1, "the scheduled run still happens");
  assert.equal(trialReads, 0, "scheduled runs never call the trial");
  assert.equal(out.pausedByTrial, undefined, "the pausedByTrial counter is gone");
});

test("runDueStockSyncs: a paid plan is not paused by the trial", async () => {
  const { runners, calls } = recordingRunners();
  await sched.runDueStockSyncs({
    env: {},
    store: fakeStore({ autoSyncTenants: ["t1"], connections: [{ tenantId: "t1", marketplace: "ebay" }] }),
    runners,
    trialStatusFor: async () => ({ metered: false, exhausted: false }),
    now: nowDate,
  });
  assert.equal(calls.ebay.length, 1);
});

test("runDueStockSyncs: one tenant's failure is counted and does not stop the others", async () => {
  const calls = [];
  const runners = {
    ebay: async ({ tenantId }) => {
      calls.push(tenantId);
      if (tenantId === "bad") {
        // A 401 is a refused login: not transient, so it is not retried.
        const err = new Error("eBay refused the token");
        err.statusCode = 401;
        throw err;
      }
      return { itemsSeen: 0, created: 0, updated: 0, errors: [] };
    },
  };
  const out = await sched.runDueStockSyncs({
    env: {},
    store: fakeStore({
      autoSyncTenants: ["bad", "good"],
      connections: [
        { tenantId: "bad", marketplace: "ebay" },
        { tenantId: "good", marketplace: "ebay" },
      ],
    }),
    runners,
    trialStatusFor: freeTrial,
    now: nowDate,
  });
  assert.deepEqual(calls, ["bad", "good"]);
  assert.equal(out.failed, 1);
  assert.equal(out.synced, 1);
});

test("runDueStockSyncs: the summary holds counts only, never tenant ids or error text", async () => {
  const { runners } = recordingRunners();
  const out = await sched.runDueStockSyncs({
    env: {},
    store: fakeStore({ autoSyncTenants: ["11111111-secret-tenant"], connections: [{ tenantId: "11111111-secret-tenant", marketplace: "ebay" }] }),
    runners,
    trialStatusFor: freeTrial,
    now: nowDate,
  });
  assert.doesNotMatch(JSON.stringify(out), /secret-tenant/);
});

test("stockSyncStore.listSyncConnections keeps only the environment the app uses", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true,
    json: async () => [
      { tenant_id: "t1", marketplace: "ebay", environment: "production" },
      { tenant_id: "t1", marketplace: "ebay", environment: "sandbox" },
      { tenant_id: "t2", marketplace: "shopify", environment: "production" },
    ],
  });
  try {
    const rows = await store.defaultStore.listSyncConnections({ SUPABASE_URL: "https://example.invalid", SUPABASE_SERVICE_ROLE_KEY: "test-service-role-placeholder" });
    assert.deepEqual(rows, [
      { tenantId: "t1", marketplace: "ebay" },
      { tenantId: "t2", marketplace: "shopify" },
    ]);
  } finally {
    globalThis.fetch = realFetch;
  }
});

// ---------- what the dashboard shows ----------

test("getScheduleStatus: active shows the real interval, the next due time, and the sites with no stock sync", async () => {
  const status = await sched.getScheduleStatus("t1", {
    env: {},
    store: fakeStore({
      schedule: { enabled: true, intervalMinutes: 30 },
      autoSyncTenants: ["t1"],
      connections: [{ tenantId: "t1", marketplace: "ebay" }],
      runs: { t1: [{ marketplace: "ebay", startedAt: minutesAgo(10), status: "success", trigger: "scheduled" }] },
    }),
    trialStatusFor: freeTrial,
    now: nowDate,
  });
  assert.equal(status.state, "active");
  assert.equal(status.intervalMinutes, 30);
  assert.equal(status.sites.find((s) => s.id === "ebay").connected, true);
  assert.equal(status.sites.find((s) => s.id === "shopify").connected, false);
  assert.ok(status.notSupported.includes("Etsy"));
  assert.equal(status.nextRunAt, new Date(NOW + (30 - 2 - 10) * MIN).toISOString());
  const text = sched.describeSchedule(status);
  assert.match(text.headline, /every 30 minutes/);
  assert.doesNotMatch(text.headline, /15/);
});

test("describeSchedule: the headline follows the stored interval, not a fixed number", () => {
  const status = { state: "active", intervalMinutes: 60, notSupported: [] };
  assert.match(sched.describeSchedule(status).headline, /every 60 minutes/);
});

test("getScheduleStatus: each off state is named plainly", async () => {
  const base = { connections: [{ tenantId: "t1", marketplace: "ebay" }], autoSyncTenants: ["t1"] };
  const run = (overrides, trial = freeTrial) =>
    sched.getScheduleStatus("t1", { env: {}, store: fakeStore({ ...base, ...overrides }), trialStatusFor: trial, now: nowDate });
  assert.equal((await run({ schedule: null })).state, "schedule_unavailable");
  assert.equal((await run({ schedule: { enabled: false, intervalMinutes: 15 } })).state, "schedule_off");
  assert.equal((await run({ autoSyncTenants: [] })).state, "auto_sync_off");
  // An exhausted trial no longer pauses the schedule; it is shown, not acted on.
  const exhausted = await run({}, async () => ({ metered: true, exhausted: true }));
  assert.equal(exhausted.state, "active");
  assert.deepEqual(exhausted.trial, { metered: true, exhausted: true });
  assert.equal((await run({ connections: [] })).state, "no_site");
});

test("getScheduleStatus: with no run yet, the next run is due now", async () => {
  const status = await sched.getScheduleStatus("t1", {
    env: {},
    store: fakeStore({ autoSyncTenants: ["t1"], connections: [{ tenantId: "t1", marketplace: "ebay" }] }),
    trialStatusFor: freeTrial,
    now: nowDate,
  });
  assert.equal(status.nextRunAt, new Date(NOW).toISOString());
});

test("describeSchedule: every state has a plain headline and no fake promise", () => {
  for (const state of ["schedule_unavailable", "schedule_off", "auto_sync_off", "no_site"]) {
    const text = sched.describeSchedule({ state, intervalMinutes: 15, notSupported: [] });
    assert.ok(text.headline.length > 10 && text.note.length > 0, state);
    assert.doesNotMatch(text.headline + text.note, /every 15 minutes/, state);
  }
});

// ---------- retry with backoff, and the attempt number ----------

function failingThenOk(failures, err) {
  const calls = [];
  return {
    calls,
    runner: async (args) => {
      calls.push(args);
      if (calls.length <= failures) throw err();
      return { itemsSeen: 1, created: 0, updated: 1, errors: [] };
    },
  };
}

test("runDueStockSyncs: a 503 is retried, with backoff, and the run succeeds on try 3", async () => {
  const sleeps = [];
  const r = failingThenOk(2, () => Object.assign(new Error("store busy"), { statusCode: 503 }));
  const out = await sched.runDueStockSyncs({
    env: {},
    store: fakeStore({ autoSyncTenants: ["t1"], connections: [{ tenantId: "t1", marketplace: "ebay" }] }),
    runners: { ebay: r.runner, shopify: async () => ({}) },
    trialStatusFor: freeTrial,
    now: nowDate,
    sleep: async (ms) => sleeps.push(ms),
  });
  assert.deepEqual(r.calls.map((c) => c.attempt), [1, 2, 3]);
  assert.deepEqual(sleeps, [1000, 4000]);
  assert.deepEqual({ synced: out.synced, failed: out.failed, retried: out.retried }, { synced: 1, failed: 0, retried: 2 });
});

test("runDueStockSyncs: a store that stays down is tried 3 times, then counted as failed", async () => {
  const r = failingThenOk(99, () => Object.assign(new Error("store down"), { statusCode: 502 }));
  const out = await sched.runDueStockSyncs({
    env: {},
    store: fakeStore({ autoSyncTenants: ["t1"], connections: [{ tenantId: "t1", marketplace: "ebay" }] }),
    runners: { ebay: r.runner, shopify: async () => ({}) },
    trialStatusFor: freeTrial,
    now: nowDate,
    sleep: async () => {},
  });
  assert.equal(r.calls.length, 3);
  assert.deepEqual({ synced: out.synced, failed: out.failed }, { synced: 0, failed: 1 });
});

test("runDueStockSyncs: a refused login is not retried", async () => {
  const r = failingThenOk(99, () => Object.assign(new Error("refused"), { statusCode: 401, connectionState: "needs_reconnect" }));
  const out = await sched.runDueStockSyncs({
    env: {},
    store: fakeStore({ autoSyncTenants: ["t1"], connections: [{ tenantId: "t1", marketplace: "ebay" }] }),
    runners: { ebay: r.runner, shopify: async () => ({}) },
    trialStatusFor: freeTrial,
    now: nowDate,
    sleep: async () => {},
  });
  assert.equal(r.calls.length, 1);
  assert.equal(out.failed, 1);
});

test("runDueStockSyncs: scheduled runs never call the trial, even when it would be exhausted", async () => {
  let trialReads = 0;
  const r = failingThenOk(0, () => new Error("unused"));
  await sched.runDueStockSyncs({
    env: {},
    store: fakeStore({ autoSyncTenants: ["t1"], connections: [{ tenantId: "t1", marketplace: "ebay" }] }),
    runners: { ebay: r.runner, shopify: async () => ({}) },
    trialStatusFor: async () => { trialReads += 1; return { metered: true, exhausted: true }; },
    now: nowDate,
  });
  assert.equal(r.calls.length, 1);
  assert.equal(trialReads, 0);
});

test("getScheduleStatus: still returns the trial key for the dashboard, but no paused state", async () => {
  const status = await sched.getScheduleStatus("t1", {
    env: {},
    store: fakeStore({ autoSyncTenants: ["t1"], connections: [{ tenantId: "t1", marketplace: "ebay" }] }),
    trialStatusFor: async () => ({ metered: true, exhausted: true }),
    now: nowDate,
  });
  assert.deepEqual(status.trial, { metered: true, exhausted: true });
  assert.equal(status.state, "active");
});

test("the Shopify runner is still in the schedule", () => {
  assert.equal(typeof sched.STOCK_SYNC_RUNNERS.shopify, "function");
  assert.equal(typeof sched.STOCK_SYNC_RUNNERS.ebay, "function");
});

test("sync log: a retried run records its attempt number in metadata (sync_logs.metadata exists, migration 0014)", async () => {
  const { svc, writes } = captureRest();
  await svc.recordSyncLog("t1", { created: 0, updated: 1, errors: [] }, { marketplace: "ebay", trigger: "scheduled", attempt: 2 });
  assert.deepEqual(writes[0].body.metadata, { attempt: 2 });
  const first = captureRest();
  await first.svc.recordSyncLog("t1", { created: 0, updated: 1, errors: [] }, { marketplace: "ebay", trigger: "manual" });
  assert.deepEqual(first.writes[0].body.metadata, {});
  assert.match(read("supabase/migrations/0014_sync_logs_tenant_id.sql"), /add column if not exists metadata jsonb/);
});

// ---------- the sync log, both engines ----------

function captureRest(rows = []) {
  const writes = [];
  const reads = [];
  const svc = Object.create(engine.InventorySyncService.prototype);
  svc._rest = async (p, options = {}) => {
    if (options.method === "POST") {
      writes.push({ path: p, body: JSON.parse(options.body) });
      return [{ ...JSON.parse(options.body) }];
    }
    reads.push(p);
    return rows;
  };
  return { svc, writes, reads };
}

test("recordSyncLog writes the tenant, the site, what started it, and the counts", async () => {
  const { svc, writes } = captureRest();
  await svc.recordSyncLog("tenant-a", { created: 2, updated: 3, errors: [], conflicts: [] }, { marketplace: "shopify", trigger: "scheduled", startedAt: minutesAgo(1) });
  const row = writes[0].body;
  assert.equal(row.tenant_id, "tenant-a");
  assert.equal(row.marketplace, "shopify");
  assert.equal(row.trigger_source, "scheduled");
  assert.equal(row.items_created, 2);
  assert.equal(row.items_updated, 3);
  assert.equal(row.status, "success");
});

test("recordFailedSync writes a failed run with the reason and no items", async () => {
  const { svc, writes } = captureRest();
  await svc.recordFailedSync("tenant-a", { marketplace: "ebay", trigger: "scheduled", startedAt: minutesAgo(1), error: "eBay Inventory API failed: HTTP 401" });
  const row = writes[0].body;
  assert.equal(row.status, "failed");
  assert.equal(row.tenant_id, "tenant-a");
  assert.equal(row.items_seen, 0);
  assert.equal(row.errors[0].error, "eBay Inventory API failed: HTTP 401");
});

test("getLastSyncStatus and getSyncHistory are scoped to the tenant", async () => {
  const { svc, reads } = captureRest([]);
  await svc.getLastSyncStatus("tenant-a");
  await svc.getSyncHistory("tenant-a", 10);
  assert.ok(reads.every((p) => p.includes("tenant_id=eq.tenant-a")), reads.join(" | "));
});

test("runEbayInventorySync: a successful run is logged for eBay with the trigger", async () => {
  const { svc, writes } = captureRest();
  const fetcher = { fetchAllListings: async () => [{ sku: "A1" }, { sku: "A2" }] };
  const syncService = Object.assign(svc, {
    syncEbayProducts: async () => ({ created: 1, updated: 1, errors: [], conflicts: [] }),
  });
  const out = await engine.runEbayInventorySync({ tenantId: "t1", userId: null, trigger: "scheduled", deps: { fetcher, syncService } });
  assert.equal(out.itemsSeen, 2);
  assert.equal(out.created, 1);
  assert.equal(writes[0].body.marketplace, "ebay");
  assert.equal(writes[0].body.trigger_source, "scheduled");
});

test("runEbayInventorySync: a failed fetch is logged as a failed run and throws 502", async () => {
  const { svc, writes } = captureRest();
  const fetcher = { fetchAllListings: async () => { throw new Error("eBay Inventory API failed: HTTP 500"); } };
  await assert.rejects(
    () => engine.runEbayInventorySync({ tenantId: "t1", trigger: "scheduled", deps: { fetcher, syncService: svc } }),
    (err) => err.statusCode === 502 && err.message === "Failed to fetch eBay inventory",
  );
  assert.equal(writes[0].body.status, "failed");
  assert.equal(writes[0].body.marketplace, "ebay");
});

test("runEbayInventorySync: a dry run writes nothing, not even the log", async () => {
  const { svc, writes } = captureRest();
  const fetcher = { fetchAllListings: async () => [] };
  svc.syncEbayProducts = async () => ({ created: 0, updated: 0, errors: [], conflicts: [] });
  await engine.runEbayInventorySync({ tenantId: "t1", dryRun: true, deps: { fetcher, syncService: svc } });
  assert.equal(writes.length, 0);
});

test("runShopifyInventorySync: updates an existing SKU and creates a new one, both inside the tenant, then logs", async () => {
  const { svc, writes } = captureRest();
  const connector = {
    fetchProducts: async () => [
      { sku: "OLD-1", title: "Old", price: 5, quantity: 2, shopify_product_id: 1, shopify_variant_id: 2 },
      { sku: "NEW-1", title: "New", price: 6, quantity: 0, shopify_product_id: 3, shopify_variant_id: 4 },
    ],
  };
  const restCalls = [];
  const restCall = async (p, options = {}) => {
    restCalls.push({ p, method: options.method || "GET" });
    if ((options.method || "GET") === "GET") return p.includes("OLD-1") ? [{ id: "x" }] : [];
    return null;
  };
  const out = await engine.runShopifyInventorySync({ tenantId: "t1", trigger: "scheduled", deps: { connector, restCall, syncService: svc } });
  assert.equal(out.created, 1);
  assert.equal(out.updated, 1);
  // Reads and updates are filtered by tenant; the insert carries tenant_id in its body.
  assert.ok(restCalls.filter((c) => c.method !== "POST").every((c) => c.p.includes("tenant_id=eq.t1")));
  assert.equal(restCalls.find((c) => c.method === "POST").p, "/products");
  assert.equal(writes[0].body.marketplace, "shopify");
  assert.equal(writes[0].body.trigger_source, "scheduled");
});

test("runWhatnotInventorySync is off unless explicitly enabled", async () => {
  const result = await engine.runWhatnotInventorySync({
    tenantId: "tenant-whatnot",
    deps: { env: {}, restCall: async () => { throw new Error("disabled sync must not read or write"); } },
  });
  assert.equal(result.skipped, "disabled_by_default");
  assert.equal(result.whatnotUpdated, 0);
  assert.equal(result.otherSitesUpdated, 0);
});

test("runWhatnotInventorySync skips missing/null stock and only pushes known quantities", async () => {
  const calls = [];
  const result = await engine.runWhatnotInventorySync({
    tenantId: "tenant-whatnot",
    deps: {
      env: { WHATNOT_TENANT_INVENTORY_SYNC_ENABLED: "true" },
      connector: {
        async importOrders() { return []; },
        async setInventory(items) { calls.push(["whatnot", items]); return { results: items.map(() => ({ status: "applied" })) }; },
      },
      ebay: { async updateInventoryQuantityForSku(...args) { calls.push(["ebay", args]); return { updated: true }; } },
      shopify: { async updateVariantQuantity(...args) { calls.push(["shopify", args]); return { updated: true }; } },
      restCall: async (path) => {
        if (path.startsWith("/whatnot_order_sync_state?")) return [{ baseline_at: "2026-12-18T00:00:00.000Z", last_seen_at: "2026-12-18T00:00:00.000Z" }];
        if (path.startsWith("/products?")) return [
          { sku: "NULL", quantity: null, shopify_variant_id: "variant-null" },
          { sku: "MISSING", shopify_variant_id: "variant-missing" },
          { sku: "ZERO", quantity: 0, shopify_variant_id: "variant-zero" },
        ];
        if (path.startsWith("/whatnot_product_links?")) return [
          { sku: "NULL", whatnot_variant_id: "v-null" },
          { sku: "MISSING", whatnot_variant_id: "v-missing" },
          { sku: "ZERO", whatnot_variant_id: "v-zero" },
        ];
        if (path.startsWith("/tenant_marketplace_connections?")) return [
          { marketplace: "ebay", environment: "production" },
          { marketplace: "shopify", environment: "production" },
        ];
        if (path.startsWith("/whatnot_show_prep_runs?")) return [];
        return null;
      },
      syncService: { async recordSyncLog() {} },
    },
  });
  assert.equal(result.whatnotUpdated, 1);
  assert.equal(result.otherSitesUpdated, 2);
  assert.deepEqual(calls.find(([site]) => site === "whatnot")[1].map((item) => [item.sku, item.quantity]), [["ZERO", 0]]);
  assert.deepEqual(calls.filter(([site]) => site === "ebay").map(([, args]) => [args[1], args[2]]), [["ZERO", 0]]);
  assert.deepEqual(calls.filter(([site]) => site === "shopify").map(([, args]) => [args[1], args[2]]), [["variant-zero", 0]]);
});

test("runWhatnotInventorySync: paid Whatnot orders apply once, advance watermark, and push exact stock to all linked sites", async () => {
  const calls = [];
  const orderCreatedAt = new Date(Date.now() - 60_000).toISOString();
  const logged = [];
  const result = await engine.runWhatnotInventorySync({
    tenantId: "tenant-whatnot",
    trigger: "scheduled",
    deps: {
      env: { WHATNOT_TENANT_INVENTORY_SYNC_ENABLED: "true" },
      connector: {
        async importOrders(args) { calls.push(["importOrders", args]); return [{ id: "order-1", status: "paid", total: 12, currency: "USD", createdAt: orderCreatedAt, items: [{ sku: "SKU-1", quantity: 1, unitPrice: 12 }] }]; },
        async setInventory(items) { calls.push(["whatnot", items]); return { results: [{ status: "applied" }] }; },
        async getShow() { throw new Error("no prepared shows expected"); },
      },
      ebay: { async updateInventoryQuantityForSku(...args) { calls.push(["ebay", args]); return { updated: true }; } },
      shopify: { async updateVariantQuantity(...args) { calls.push(["shopify", args]); return { updated: true }; } },
      restCall: async (path, options = {}) => {
        calls.push([options.method || "GET", path, options.body ? JSON.parse(options.body) : null]);
        if (path.startsWith("/whatnot_order_sync_state?")) return [{ baseline_at: new Date(Date.now() - 86400000).toISOString(), last_seen_at: new Date(Date.now() - 120000).toISOString() }];
        if (path === "/rpc/apply_whatnot_order_inventory") return { applied: true, itemsRecorded: 1 };
        if (path === "/products?") return [];
        if (path.startsWith("/products?")) return [{ sku: "SKU-1", quantity: 2, updated_at: orderCreatedAt, shopify_variant_id: "variant-1" }];
        if (path.startsWith("/whatnot_product_links?")) return [{ sku: "SKU-1", whatnot_product_id: "product-1", whatnot_variant_id: "variant-1" }];
        if (path.startsWith("/tenant_marketplace_connections?")) return [{ marketplace: "ebay", environment: "production" }, { marketplace: "shopify", environment: "production" }];
        if (path.startsWith("/whatnot_show_prep_runs?")) return [];
        if (path === "/rpc/advance_whatnot_order_sync_state") return null;
        return null;
      },
      syncService: { async recordSyncLog(...args) { logged.push(args); } },
    },
  });
  assert.equal(result.ordersApplied, 1);
  assert.equal(result.itemsSold, 1);
  assert.equal(result.whatnotUpdated, 1);
  assert.equal(result.otherSitesUpdated, 2);
  assert.ok(calls.some(([site, args]) => site === "ebay" && args[2] === 2));
  assert.ok(calls.some(([site, args]) => site === "shopify" && args[2] === 2));
  assert.ok(calls.some(([site, items]) => site === "whatnot" && items[0].quantity === 2));
  assert.ok(calls.some(([method, path]) => method === "POST" && path === "/rpc/apply_whatnot_order_inventory"));
  assert.ok(calls.some(([method, path, body]) => method === "POST" && path === "/rpc/advance_whatnot_order_sync_state" && body.p_seen_at === orderCreatedAt));
  assert.equal(logged.length, 1);
});

test("runShopifyInventorySync: an empty store writes nothing", async () => {
  const { svc, writes } = captureRest();
  const out = await engine.runShopifyInventorySync({
    tenantId: "t1",
    deps: { connector: { fetchProducts: async () => [] }, restCall: async () => { throw new Error("should not be called"); }, syncService: svc },
  });
  assert.equal(out.empty, true);
  assert.equal(writes.length, 0);
});

test("runShopifyInventorySync: a failed store read is logged as failed and throws 502", async () => {
  const { svc, writes } = captureRest();
  await assert.rejects(
    () => engine.runShopifyInventorySync({
      tenantId: "t1",
      deps: { connector: { fetchProducts: async () => { throw new Error("Shopify token expired"); } }, restCall: async () => null, syncService: svc },
    }),
    (err) => err.statusCode === 502,
  );
  assert.equal(writes[0].body.status, "failed");
  assert.equal(writes[0].body.marketplace, "shopify");
});

// ---------- the migration and the screen (regression guards) ----------

test("the schedule migration has the 5-minute tick, the interval check, and no secret values", () => {
  const sql = read("supabase/migrations/202612180001_stock_sync_schedule.sql");
  assert.match(sql, /'\*\/5 \* \* \* \*'/);
  assert.match(sql, /interval_minutes between 5 and 1440/);
  assert.match(sql, /stock_sync_cron_secret/);
  assert.doesNotMatch(sql, /eyJ|sk_live|sk-[A-Za-z0-9]{16,}|supabase\.co|https?:\/\//);
});

test("the dashboard no longer promises a fixed 15-minute sync", () => {
  const tsx = read("components/InventorySyncDashboard.tsx");
  assert.doesNotMatch(tsx, /every 15 minutes/i);
  assert.match(tsx, /schedule\.text\.headline/);
});

test("the cron route refuses without a configured secret and checks it in constant time", () => {
  const route = read("pages/api/cron/stock-sync.js");
  assert.match(route, /STOCK_SYNC_CRON_SECRET/);
  assert.match(route, /status\(503\)/);
  assert.match(route, /isValidCronSecret\(req\.headers\["x-cron-secret"\]/);
});

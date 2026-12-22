"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { healthPassLines, noWriteDb, runHealthPass, withTimeout } = require("../lib/buddy/healthPass");
const { loadTsModule } = require("./helpers/load-ts");
const { plainReconnectReason, ebayTokenOrSkip } = require("../lib/buddy/ebayAccess");

test("noWriteDb blocks every write terminal while reads pass through", async () => {
  const written = [];
  const real = {
    from(table) {
      return {
        select() {
          return {
            eq() {
              return { range: () => ({ data: [{ sku: "keep" }], error: null }) };
            },
          };
        },
        upsert(row) {
          written.push({ table, row });
          return { data: [row], error: null };
        },
        insert(row) {
          written.push({ table, row });
          return { data: row, error: null };
        },
        update() {
          return { select: () => ({ data: [{ state: "would-write" }], error: null }) };
        },
      };
    },
    rpc: async () => ({ data: 1, error: null }),
  };
  const db = noWriteDb(real);
  const read = await db.from("products").select().eq("tenant_id", "t").range();
  assert.equal(read.data[0].sku, "keep");
  const upsert = await db.from("shipping_plans").upsert({ plan: 1 }, { onConflict: "x" });
  assert.deepEqual(upsert, { data: [], error: null });
  const chained = await db.from("shipping_plans").update({ state: "buying" }).select("id,state,plan");
  assert.deepEqual(chained, { data: [], error: null });
  const insert = await db.from("token_refresh_log").insert({ a: 1 });
  assert.deepEqual(insert, { data: [], error: null });
  const rpc = await db.rpc("decide_shipping", {});
  assert.deepEqual(rpc, { data: [], error: null });
  assert.deepEqual(written, []);
});

test("runHealthPass prints exactly one ran OK / skipped / CRASHED line per step", async () => {
  const report = await runHealthPass({
    label: "fixture pass",
    order: ["ok_step", "skip_step", "bad_step", "unconfigured"],
    steps: {
      ok_step: async () => ({ detail: "3 plans; nothing was sent." }),
      skip_step: async () => ({
        status: "skipped",
        detail: "Needs eBay connected — this step waits quietly.",
      }),
      bad_step: async () => {
        throw new Error("The orders table could not be read.");
      },
    },
  });
  assert.deepEqual(report.counts, { ok: 1, skipped: 2, crashed: 1 });
  assert.deepEqual(report.steps[3], {
    id: "unconfigured",
    outcome: "skipped",
    reason: "Step is not configured.",
  });
  const lines = healthPassLines(report);
  assert.equal(lines[0], "fixture pass: 1 ran OK, 2 skipped, 1 crashed");
  assert.match(lines[1], /^ran OK  ok_step — 3 plans/);
  assert.match(lines[2], /^skipped skip_step — Needs eBay connected/);
  assert.match(lines[3], /^CRASHED bad_step — The orders table could not be read\./);
  assert.match(lines[4], /^skipped unconfigured — Step is not configured\./);
});

test("a hung step crashes with a timeout instead of hanging the pass", async () => {
  const report = await runHealthPass({
    label: "timeout pass",
    order: ["hangs"],
    timeoutMs: 40,
    steps: { hangs: () => new Promise(() => {}) },
  });
  assert.equal(report.counts.crashed, 1);
  assert.match(report.steps[0].error, /hangs timed out after 0s/);
  const resolved = await withTimeout(Promise.resolve("fine"), 1000, "nope");
  assert.equal(resolved, "fine");
});

test("the route exposes the dry-run seam the pass uses", () => {
  const route = loadTsModule("pages/api/cron/morning-run.ts");
  assert.equal(typeof route.buildMorningSteps, "function");
  assert.equal(typeof route.executeMorningRun, "function");
  const source = require("node:fs").readFileSync(
    require("node:path").join(__dirname, "../pages/api/cron/morning-run.ts"),
    "utf8",
  );
  assert.match(source, /dryRun: true/);
  assert.match(source, /MORNING_RUN_DRY_RUN/);
  assert.match(source, /noWriteDb\(db\)/);
  assert.match(source, /runCheck\(db, tenantId, \{ token: t\.token, request: fetch, dryRun \}\)/);
  assert.match(source, /morning\(orders, generateText, recordLesson, \{ dryRun \}\)/);
  assert.match(source, /Dry run: stock counts left untouched/);
  assert.match(source, /if \(t\.skip\) return \{ status: "skipped"/);
  const script = require("node:fs").readFileSync(
    require("node:path").join(__dirname, "health-pass.js"),
    "utf8",
  );
  assert.match(script, /buildMorningSteps/);
  assert.match(script, /noWriteDb\(db\)/);
});

test("health-pass loads .env.local by itself so plain `node scripts/health-pass.js` needs no flags", () => {
  const script = fs.readFileSync(path.join(__dirname, "../scripts/health-pass.js"), "utf8");
  assert.ok(script.includes('const { loadEnvConfig } = require("@next/env")'), "loads @next/env itself");
  assert.ok(script.includes("loadEnvConfig(process.cwd());"), "calls loadEnvConfig for the working dir");
});

test("the health pass skips shipping_saver when listing health data is unavailable instead of crashing it", async () => {
  const route = loadTsModule("pages/api/cron/morning-run.ts");
  const db = {
    from(table) {
      const builder = {
        select() {
          return builder;
        },
        eq() {
          return builder;
        },
        neq() {
          return builder;
        },
        or() {
          return builder;
        },
        order() {
          return builder;
        },
        range() {
          if (table === "products")
            return { data: null, error: { message: 'relation "products" does not exist' } };
          return { data: [] };
        },
      };
      return builder;
    },
  };
  const { steps } = route.buildMorningSteps({
    db: noWriteDb(db),
    tenantId: "tenant-1",
    runDate: "2026-12-12",
    timezone: "America/New_York",
    dryRun: true,
    deps: {},
    recordLesson: async () => ({ added: null }),
  });
  const report = await runHealthPass({
    label: "fixture pass",
    order: ["shipping_saver"],
    steps,
  });
  assert.equal(report.counts.crashed, 0);
  assert.equal(report.steps[0].id, "shipping_saver");
  assert.equal(report.steps[0].outcome, "skipped");
  assert.match(report.steps[0].reason, /listing health data is unavailable/i);
  assert.match(report.steps[0].reason, /buys nothing/i);
});

test("a missing or refused eBay connection is a plain skip, never raw connector text", async () => {
  assert.match(
    plainReconnectReason(new Error("This account hasn't connected eBay yet.")),
    /Needs eBay connected — connect it on Channels/,
  );
  assert.match(
    plainReconnectReason(
      Object.assign(new Error("eBay token refresh returned HTTP 400 (invalid_grant: revoked)"), {
        statusCode: 400,
      }),
    ),
    /Needs a reconnect on Channels/,
  );
  assert.match(
    plainReconnectReason(new Error("eBay denied the fulfillment-policy check (403 scope)")),
    /newer eBay permissions/,
  );
  assert.match(
    plainReconnectReason(new Error("eBay did not respond within 10s")),
    /try again next run and never alerts/,
  );
  const skip = await ebayTokenOrSkip(async () => {
    throw new Error("This account hasn't connected eBay yet.");
  });
  assert.equal(skip.token, undefined);
  assert.match(skip.skip, /Needs eBay connected/);
  const good = await ebayTokenOrSkip(async () => "tok");
  assert.equal(good.token, "tok");
  assert.equal(good.skip, undefined);
});

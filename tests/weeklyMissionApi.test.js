"use strict";
// tests/weeklyMissionApi.test.js — Step 2 tests: mission approval, board sync/offline retry,
// GET /api/empire/mission auth, Buddy weekly_mission tool, navigation & /start links.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bl-weekly-mission-"));
process.env.DATA_DIR = tmpDir;

delete require.cache[require.resolve("../lib/weeklyMissionStore")];

const { buildWeeklyMission } = require("../lib/weeklyMission");
const {
  approveMission,
  declineMission,
  getMissionRecord,
  retryPendingMissionSyncs,
} = require("../lib/weeklyMissionStore");
const { EMPIRE_ROUTES } = require("../lib/empireContract");
const { resolvePage } = require("../lib/buddy/navigation");
const { loadTsModule } = require("../scripts/helpers/load-ts");
const tools = loadTsModule("lib/buddy/tools.ts");

const NOW = new Date("2026-12-23T15:00:00Z");

test("approveMission posts order to /api/mission/orders with Bearer EMPIRE_OPERATOR_TOKEN and never leaks token", async () => {
  const mission = buildWeeklyMission({ now: NOW });
  let captured = null;
  const fakeFetch = async (url, init) => {
    captured = { url, init };
    return new Response(JSON.stringify({ ok: true, id: "ord-123" }), {
      status: 201,
      headers: { "content-type": "application/json" },
    });
  };

  const secretToken = "fixture-operator-token-never-leaked";
  const result = await approveMission({
    tenantId: "tenant-m1",
    mission,
    env: {
      EMPIRE_OPERATOR_TOKEN: secretToken,
      EMPIRE_COMMAND_CENTER_URL: "http://127.0.0.1:3999",
    },
    fetchImpl: fakeFetch,
    now: NOW,
  });

  assert.equal(result.ok, true);
  assert.equal(result.boardSynced, true);
  assert.equal(result.record.status, "approved");
  assert.equal(result.record.boardSync.status, "synced");
  assert.equal(result.record.boardSync.orderId, "ord-123");
  assert.equal(captured.url, "http://127.0.0.1:3999/api/mission/orders");
  assert.equal(captured.init.method, "POST");
  assert.equal(captured.init.headers.Authorization, `Bearer ${secretToken}`);

  const sentBody = JSON.parse(captured.init.body);
  assert.equal(sentBody.missionId, mission.id);
  assert.equal(sentBody.draftOnly, true);
  assert.equal(sentBody.tasks.length, mission.tasks.length);

  // Never leak operator token into stored record or response
  assert.equal(JSON.stringify(result).includes(secretToken), false);
});

test("when mission board is offline: approveMission stores locally as approved and retryPendingMissionSyncs delivers later", async () => {
  const mission = buildWeeklyMission({ now: NOW });
  const offlineFetch = async () => {
    throw new Error("ECONNREFUSED");
  };

  const first = await approveMission({
    tenantId: "tenant-m2",
    mission,
    env: {
      EMPIRE_OPERATOR_TOKEN: "fixture-token-2",
      EMPIRE_COMMAND_CENTER_URL: "http://127.0.0.1:3998",
    },
    fetchImpl: offlineFetch,
    now: NOW,
  });

  assert.equal(first.ok, true);
  assert.equal(first.boardSynced, false);
  assert.equal(first.record.status, "approved");
  assert.equal(first.record.boardSync.status, "pending_retry");
  assert.match(first.message, /saved locally/i);
  assert.match(first.message, /retry later/i);

  const stored = getMissionRecord("tenant-m2", mission.weekStart);
  assert.equal(stored.status, "approved");
  assert.equal(stored.boardSync.status, "pending_retry");

  // Board comes back online -> retry succeeds
  let retriedUrl = null;
  const onlineFetch = async (url) => {
    retriedUrl = url;
    return new Response(JSON.stringify({ ok: true, orderId: "ord-retry-9" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  const retried = await retryPendingMissionSyncs({
    tenantId: "tenant-m2",
    env: {
      EMPIRE_OPERATOR_TOKEN: "fixture-token-2",
      EMPIRE_COMMAND_CENTER_URL: "http://127.0.0.1:3998",
    },
    fetchImpl: onlineFetch,
    now: NOW,
  });

  assert.equal(retried.length, 1);
  assert.equal(retriedUrl, "http://127.0.0.1:3998/api/mission/orders");
  assert.equal(retried[0].boardSync.status, "synced");
  assert.equal(retried[0].boardSync.orderId, "ord-retry-9");
});

test("declineMission saves declined locally and never posts anything", () => {
  const mission = buildWeeklyMission({ now: NOW });
  const res = declineMission({ tenantId: "tenant-m3", mission, now: NOW });
  assert.equal(res.ok, true);
  assert.equal(res.record.status, "declined");
  assert.equal(res.record.boardSync, null);
  assert.equal(getMissionRecord("tenant-m3", mission.weekStart).status, "declined");
});

test("GET /api/empire/mission enforces X-Empire-Key and is listed in EMPIRE_ROUTES", () => {
  assert.ok(EMPIRE_ROUTES.includes("/empire/mission"));
  const routeFile = path.join(__dirname, "..", "pages", "api", "empire", "mission.js");
  assert.ok(fs.existsSync(routeFile));
  const src = fs.readFileSync(routeFile, "utf8");
  assert.match(src, /requireEmpireKey\(req, res\)/);
  assert.match(src, /req\.method !== "GET"/);
});

test("Buddy answers 'what is this week's mission', navigation resolves /mission, and /start links to /mission", async () => {
  assert.equal(resolvePage("weekly mission")?.path, "/mission");
  assert.equal(resolvePage("mission")?.path, "/mission");
  assert.equal(resolvePage("this week's mission")?.path, "/mission");

  const startSrc = fs.readFileSync(path.join(__dirname, "..", "pages", "start.js"), "utf8");
  assert.match(startSrc, /href="\/mission"/);

  const out = await tools.runTool(
    "weekly_mission",
    {},
    {
      listProducts: async () => [],
      listOrders: async () => [],
      now: () => NOW.getTime(),
    }
  );
  assert.ok(out.result.title);
  assert.ok(Array.isArray(out.result.tasks) && out.result.tasks.length >= 1);
  assert.match(out.result.summary, /This week's mission/i);
  assert.match(out.result.summary, /sample size:/i);
  assert.equal(out.links[0].path, "/mission");
});

test("cleanup temp dir", () => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

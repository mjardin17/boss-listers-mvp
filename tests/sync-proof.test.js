"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { readLastInventorySync, formatSyncProof } = require("../lib/buddy/syncProof");
const { parseSchtasksCsv, findFailedScheduledTasks } = require("../lib/buddy/scheduledTaskAlerts");
const { collectNeedsJosh } = require("../lib/buddy/needsJosh");

test("syncProof reads last inventory-sync.log entry and formats sync proof line", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sync-proof-"));
  const logPath = path.join(tmpDir, "inventory-sync.log");
  fs.writeFileSync(
    logPath,
    [
      JSON.stringify({ at: "2026-12-20T18:00:00.000Z", ebayLive: 90, applied: [], ebayChanged: [], whatnot: {} }),
      JSON.stringify({
        at: "2026-12-20T18:43:24.004Z",
        ebayLive: 92,
        applied: [{ sku: "a" }],
        ebayChanged: [],
        whatnot: { lowered: [{ sku: "b" }], raised: [], ebayLowered: [] },
      }),
    ].join("\n") + "\n",
    "utf8",
  );

  const sync = readLastInventorySync({ logPath });
  assert.deepEqual(sync, {
    lastSyncAt: "2026-12-20T18:43:24.004Z",
    itemsChecked: 92,
    itemsChanged: 2,
  });

  const line = formatSyncProof({ sync, connections: { ok: 5, broken: 1 } });
  assert.equal(
    line,
    "Sync proof: last stock sync 2026-12-20T18:43:24.004Z, 92 items checked, 2 changed; connections 5 OK vs 1 broken.",
  );
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("scheduledTaskAlerts flags failed BossListers tasks in last 24h and ignores running/ok tasks", () => {
  const csv = [
    '"HostName","TaskName","Next Run Time","Status","Logon Mode","Last Run Time","Last Result"',
    '"PC","\\BossListers Inventory Sync","12/20/2026 3:00:00 PM","Ready","Interactive","12/20/2026 2:43:00 PM","0"',
    '"PC","\\BossListers Watchdog","12/20/2026 2:48:00 PM","Running","Interactive","12/20/2026 2:43:01 PM","2147946720"',
    '"PC","\\BossListers Checker","12/20/2026 3:45:00 PM","Ready","Interactive","12/20/2026 2:45:00 PM","1"',
    '"PC","\\BossListers OldFailure","12/20/2026 3:45:00 PM","Ready","Interactive","12/18/2026 1:00:00 PM","1"',
  ].join("\n");

  const tasks = parseSchtasksCsv(csv);
  const nowMs = Date.parse("12/20/2026 2:50:00 PM");
  const alerts = findFailedScheduledTasks({
    tasks,
    nowMs,
    readLogError: (name) => (name === "\\BossListers Checker" ? "Error: checker route mismatch" : ""),
  });

  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].id, "task-bosslisters-checker");
  assert.match(alerts[0].title, /BossListers Checker.*exit 1/);
  assert.match(alerts[0].why, /Error: checker route mismatch/);
});

test("collectNeedsJosh includes failed scheduled task alerts", async () => {
  const fakeDb = {
    from() {
      const b = {
        select: () => b,
        eq: () => b,
        limit: () => b,
        maybeSingle: () => ({ data: null, error: null }),
        then: (r) => r({ data: [], error: null }),
      };
      return b;
    },
  };
  const out = await collectNeedsJosh({
    db: fakeDb,
    env: {},
    taskAlerts: [
      {
        id: "task-bosslisters-checker",
        kind: "setting",
        title: "Scheduled task failed: BossListers Checker (exit 1)",
        why: "Last run failed with code 1",
        actionUrl: "/buddy-live",
      },
    ],
  });
  assert.ok(out.items.some((i) => i.id === "task-bosslisters-checker"));
});

"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const {
  defaultLogFile,
  parseListeningPids,
  backoffDelayMs,
  inspectTailscaleServeConfig,
  createLogger,
  createWatchdogState,
  runCheckCycle,
} = require("../lib/buddy/watchdog");

const HEALTHY_TS_JSON = JSON.stringify({
  TCP: {
    "443": { HTTPS: true },
    "8443": { HTTPS: true },
    "8444": { HTTPS: true },
  },
  Web: {
    "jardins.tailecd816.ts.net:443": { Handlers: { "/": { Proxy: "http://127.0.0.1:3010" } } },
    "jardins.tailecd816.ts.net:8443": { Handlers: { "/": { Proxy: "http://127.0.0.1:3001" } } },
    "jardins.tailecd816.ts.net:8444": { Handlers: { "/": { Proxy: "http://127.0.0.1:4173" } } },
  },
  AllowFunnel: {
    "jardins.tailecd816.ts.net:443": true,
    "jardins.tailecd816.ts.net:8443": true,
  },
});

function jsonResponse(status, payload) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
  };
}

test("parseListeningPids returns only TCP LISTENING PIDs on exact port 3001", () => {
  const sample = [
    "  Proto  Local Address          Foreign Address        State           PID",
    "  TCP    0.0.0.0:3001           0.0.0.0:0              LISTENING       3084",
    "  TCP    [::]:3001              [::]:0                 LISTENING       3084",
    "  TCP    0.0.0.0:30010          0.0.0.0:0              LISTENING       9999",
    "  TCP    127.0.0.1:3001         127.0.0.1:51234        ESTABLISHED     7777",
    "  TCP    127.0.0.1:3010         0.0.0.0:0              LISTENING       8888",
    "  TCP    127.0.0.1:3001         0.0.0.0:0              LISTENING       4",
    "  TCP    127.0.0.1:3001         0.0.0.0:0              LISTENING       5555",
    "  UDP    0.0.0.0:3001           *:*                                    6666",
  ].join("\r\n");

  assert.deepEqual(parseListeningPids(sample, 3001, 5555), [3084]);
});

test("restarts only after 2 consecutive health failures and stops only port 3001 PIDs", async () => {
  const state = createWatchdogState();
  const logs = [];
  const stoppedPids = [];
  let launched = 0;
  let clock = 1_700_000_000_000;
  let appUp = false;

  const deps = {
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
    fetchImpl: async (url) => {
      if (url.includes("localhost:3001")) {
        if (!appUp) throw Object.assign(new Error("fetch failed"), { cause: { code: "ECONNREFUSED" } });
        return jsonResponse(200, { ok: true });
      }
      return jsonResponse(200, { ok: true });
    },
    findListeningPids: async () => (stoppedPids.length ? [] : [3084]),
    stopPid: async (pid) => {
      stoppedPids.push(pid);
    },
    launchApp: async () => {
      launched += 1;
      appUp = true;
    },
    getTailscaleServeJson: async () => HEALTHY_TS_JSON,
    restoreTailscaleRoute: async () => {
      throw new Error("should not restore healthy tailscale");
    },
    log: (level, msg) => logs.push(`[${level}] ${msg}`),
  };

  const first = await runCheckCycle(state, deps);
  assert.equal(first.restarted, false);
  assert.equal(launched, 0);
  assert.equal(state.consecutiveFailures, 1);
  assert.equal(stoppedPids.length, 0);

  clock += 60_000;
  const second = await runCheckCycle(state, deps);
  assert.equal(second.restarted, true);
  assert.equal(second.restartSucceeded, true);
  assert.equal(launched, 1);
  assert.deepEqual(stoppedPids, [3084]);
  assert.equal(state.consecutiveFailures, 0);
  assert.equal(state.consecutiveRestartFailures, 0);
  assert.ok(logs.some((line) => line.includes("[RESTART] OK")));
});

test("after 3 failed restarts, backs off longer between tries and sends exactly one alert via lib/checker/alerts.js", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "boss-watchdog-alert-"));
  const alertStateFile = path.join(dir, "alert-state.json");
  try {
    const state = createWatchdogState();
    let clock = 1_700_000_000_000;
    let launchCalls = 0;
    const resendCalls = [];
    const env = {
      RESEND_API_KEY: "test-key",
      STOCK_ALERT_FROM_EMAIL: "alerts@example.test",
      CHECKER_ALERT_EMAIL: "owner@example.test",
    };

    const deps = {
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
      },
      startupWaitMs: 4000,
      startupPollMs: 1000,
      backoffSchedule: [5 * 60_000, 10 * 60_000],
      fetchImpl: async (url, options) => {
        if (url === "https://api.resend.com/emails") {
          resendCalls.push(JSON.parse(options.body));
          return jsonResponse(200, { id: "email_1" });
        }
        return jsonResponse(503, { ok: false, error: "unavailable" });
      },
      findListeningPids: async () => [],
      launchApp: async () => {
        launchCalls += 1;
      },
      getTailscaleServeJson: async () => HEALTHY_TS_JSON,
      alertStateFile,
      env,
      log: () => {},
    };

    // Failure 1 -> wait
    await runCheckCycle(state, deps);
    assert.equal(launchCalls, 0);

    // Failure 2 -> restart attempt 1 (fails)
    clock += 60_000;
    await runCheckCycle(state, deps);
    assert.equal(launchCalls, 1);
    assert.equal(state.consecutiveRestartFailures, 1);
    assert.equal(resendCalls.length, 0);

    // Next minute -> restart attempt 2 (fails)
    clock += 60_000;
    await runCheckCycle(state, deps);
    assert.equal(launchCalls, 2);
    assert.equal(state.consecutiveRestartFailures, 2);
    assert.equal(resendCalls.length, 0);

    // Next minute -> restart attempt 3 (fails) -> triggers 5m backoff + ONE alert
    clock += 60_000;
    await runCheckCycle(state, deps);
    assert.equal(launchCalls, 3);
    assert.equal(state.consecutiveRestartFailures, 3);
    assert.equal(resendCalls.length, 1);
    assert.match(resendCalls[0].subject, /BossListers app/);
    assert.ok(state.nextRestartAllowedAt >= clock + 5 * 60_000 - 1000);

    // 1 minute later (still inside 5m backoff) -> does NOT restart and does NOT re-alert
    clock += 60_000;
    const duringBackoff = await runCheckCycle(state, deps);
    assert.equal(duringBackoff.restarted, false);
    assert.equal(launchCalls, 3);
    assert.equal(resendCalls.length, 1);

    // After 5m backoff expires -> tries 4th restart, enters 10m backoff, still no second alert
    clock = state.nextRestartAllowedAt + 1000;
    const afterBackoff = await runCheckCycle(state, deps);
    assert.equal(afterBackoff.restarted, true);
    assert.equal(launchCalls, 4);
    assert.equal(state.consecutiveRestartFailures, 4);
    assert.equal(resendCalls.length, 1);
    assert.equal(backoffDelayMs(4, { schedule: [5 * 60_000, 10 * 60_000] }), 10 * 60_000);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("skips alert cleanly when Checker email env vars are unset", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "boss-watchdog-noenv-"));
  try {
    const state = createWatchdogState();
    state.consecutiveFailures = 1;
    state.consecutiveRestartFailures = 2;
    let clock = 1_700_000_000_000;
    const out = await runCheckCycle(state, {
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
      },
      startupWaitMs: 1000,
      startupPollMs: 500,
      fetchImpl: async () => jsonResponse(503, { ok: false }),
      findListeningPids: async () => [],
      launchApp: async () => {},
      alertStateFile: path.join(dir, "alert.json"),
      env: {},
      log: () => {},
    });
    assert.equal(out.alertOutcome.sent, false);
    assert.equal(out.alertOutcome.skipped, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("inspectTailscaleServeConfig validates 8443 Funnel route and watchdog restores it when dropped", async () => {
  const good = inspectTailscaleServeConfig(HEALTHY_TS_JSON);
  assert.equal(good.ok, true);
  assert.equal(good.host, "jardins.tailecd816.ts.net");
  assert.equal(good.funnel, true);

  const missing8443 = JSON.stringify({
    TCP: { "443": { HTTPS: true } },
    Web: { "jardins.tailecd816.ts.net:443": { Handlers: { "/": { Proxy: "http://127.0.0.1:3010" } } } },
    AllowFunnel: { "jardins.tailecd816.ts.net:443": true },
  });
  assert.equal(inspectTailscaleServeConfig(missing8443).ok, false);

  const noFunnel = JSON.stringify({
    TCP: { "8443": { HTTPS: true } },
    Web: { "jardins.tailecd816.ts.net:8443": { Handlers: { "/": { Proxy: "http://127.0.0.1:3001" } } } },
    AllowFunnel: {},
  });
  assert.equal(inspectTailscaleServeConfig(noFunnel).ok, false);

  const state = createWatchdogState();
  let restoredArgs = null;
  let currentJson = missing8443;
  const result = await runCheckCycle(state, {
    fetchImpl: async () => jsonResponse(200, { ok: true }),
    getTailscaleServeJson: async () => currentJson,
    restoreTailscaleRoute: async (args) => {
      restoredArgs = args;
      currentJson = HEALTHY_TS_JSON;
    },
    log: () => {},
  });

  assert.equal(result.appHealthy, true);
  assert.equal(result.tailscale.ok, true);
  assert.equal(result.tailscale.restored, true);
  assert.deepEqual(restoredArgs, { tailscalePort: 8443, targetPort: 3001 });
});

test("defaultLogFile points under LOCALAPPDATA (not the repo) and logger writes timestamped lines", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "boss-watchdog-log-"));
  try {
    const file = defaultLogFile({ LOCALAPPDATA: dir });
    assert.equal(file, path.join(dir, "BossListers", "watchdog.log"));
    const log = createLogger({ logFile: file });
    log("CHECK", "app=OK http://localhost:3001/api/health (200)");
    const content = fs.readFileSync(file, "utf8");
    assert.match(content, /\[CHECK\] app=OK http:\/\/localhost:3001\/api\/health \(200\)/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

"use strict";
// lib/buddy/watchdog.js
// Self-healing watchdog for BossListers (port 3001) and its Tailscale HTTPS
// 8443 Funnel route. Extends the existing scripts/start-bosslisters.vbs launch
// path and lib/checker/alerts.js notification path; never touches any other
// node process or other Tailscale ports.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { sendCheckerAlert, markCheckerAlertOk } = require("../checker/alerts");

const DEFAULT_PORT = 3001;
const DEFAULT_HEALTH_URL = `http://localhost:${DEFAULT_PORT}/api/health`;
const DEFAULT_TAILSCALE_PORT = 8443;
const DEFAULT_CHECK_INTERVAL_MS = 60 * 1000;
const DEFAULT_HEALTH_TIMEOUT_MS = 10 * 1000;
const DEFAULT_FAILURES_BEFORE_RESTART = 2;
const DEFAULT_RESTARTS_BEFORE_BACKOFF = 3;
const DEFAULT_BACKOFF_MS = [5 * 60 * 1000, 10 * 60 * 1000, 15 * 60 * 1000, 30 * 60 * 1000];
const DEFAULT_STARTUP_WAIT_MS = 60 * 1000;
const DEFAULT_STARTUP_POLL_MS = 2 * 1000;
const DEFAULT_STOP_WAIT_MS = 5 * 1000;
const DEFAULT_LOG_MAX_BYTES = 5 * 1024 * 1024;
const WATCHDOG_ALERT_ID = "app:watchdog";

function defaultLogDir(env = process.env) {
  const localAppData = String(env.LOCALAPPDATA || "").trim() || path.join(os.homedir(), "AppData", "Local");
  return path.join(localAppData, "BossListers");
}

function defaultLogFile(env = process.env) {
  return path.join(defaultLogDir(env), "watchdog.log");
}

function defaultAlertStateFile(env = process.env) {
  return path.join(defaultLogDir(env), "watchdog-alert-state.json");
}

function redact(text) {
  return String(text || "")
    .replace(/\r?\n/g, " ")
    .replace(/(?:bearer\s+)[\w.-]+/gi, "[hidden]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 400);
}

/**
 * Parses `netstat -ano` output and returns unique PIDs listening on `port`.
 * Only matches TCP LISTENING sockets bound to exact `:port` (IPv4 or IPv6),
 * never matches other ports (e.g. 30010) and never returns system or self PIDs.
 */
function parseListeningPids(netstatOutput, port = DEFAULT_PORT, excludePid = process.pid) {
  const targetPort = Number(port);
  if (!Number.isInteger(targetPort) || targetPort <= 0) return [];
  const pids = new Set();
  const lines = String(netstatOutput || "").split(/\r?\n/);
  const exactPortRe = new RegExp(`:(?:${targetPort})$`);
  for (const rawLine of lines) {
    const tokens = rawLine.trim().split(/\s+/);
    if (tokens.length < 5) continue;
    const proto = tokens[0].toUpperCase();
    const localAddr = tokens[1];
    const state = tokens[3].toUpperCase();
    const pid = Number(tokens[4]);
    if (proto !== "TCP") continue;
    if (state !== "LISTENING") continue;
    if (!exactPortRe.test(localAddr)) continue;
    if (!Number.isInteger(pid) || pid <= 4 || pid === excludePid) continue;
    pids.add(pid);
  }
  return [...pids].sort((a, b) => a - b);
}

/**
 * Computes how long to wait before the next restart attempt once restart
 * failures reach the backoff threshold (default: 3 failed restarts).
 */
function backoffDelayMs(
  consecutiveRestartFailures,
  { threshold = DEFAULT_RESTARTS_BEFORE_BACKOFF, schedule = DEFAULT_BACKOFF_MS } = {},
) {
  if (consecutiveRestartFailures < threshold || !Array.isArray(schedule) || !schedule.length) return 0;
  const idx = Math.min(consecutiveRestartFailures - threshold, schedule.length - 1);
  return Math.max(0, Number(schedule[idx]) || 0);
}

/**
 * Inspects `tailscale serve status --json` output to verify that HTTPS on
 * `tailscalePort` (8443) is served with Funnel enabled and proxied to
 * `targetPort` (3001). Never inspects or modifies other ports.
 */
function inspectTailscaleServeConfig(
  jsonText,
  { tailscalePort = DEFAULT_TAILSCALE_PORT, targetPort = DEFAULT_PORT } = {},
) {
  let parsed;
  try {
    parsed = typeof jsonText === "string" ? JSON.parse(jsonText) : jsonText;
  } catch (error) {
    return { ok: false, host: null, proxy: null, funnel: false, reason: `invalid tailscale JSON: ${redact(error.message)}` };
  }
  if (!parsed || typeof parsed !== "object") {
    return { ok: false, host: null, proxy: null, funnel: false, reason: "empty tailscale serve config" };
  }
  const portKey = String(tailscalePort);
  const tcpEntry = parsed.TCP && parsed.TCP[portKey];
  if (!tcpEntry || tcpEntry.HTTPS !== true) {
    return { ok: false, host: null, proxy: null, funnel: false, reason: `TCP HTTPS ${portKey} is not enabled` };
  }
  const web = parsed.Web && typeof parsed.Web === "object" ? parsed.Web : {};
  const suffix = `:${portKey}`;
  const matchedKey = Object.keys(web).find((key) => key.endsWith(suffix));
  if (!matchedKey) {
    return { ok: false, host: null, proxy: null, funnel: false, reason: `no Web handler registered for port ${portKey}` };
  }
  const host = matchedKey.slice(0, -suffix.length);
  const rootHandler = web[matchedKey]?.Handlers?.["/"];
  const proxy = String(rootHandler?.Proxy || "").trim();
  const expectedProxyRe = new RegExp(`^https?://(?:127\\.0\\.0\\.1|localhost):${Number(targetPort)}/?$`, "i");
  if (!expectedProxyRe.test(proxy)) {
    return {
      ok: false,
      host,
      proxy: proxy || null,
      funnel: false,
      reason: `port ${portKey} proxies to "${proxy || "none"}" instead of http://127.0.0.1:${targetPort}`,
    };
  }
  const funnel = Boolean(parsed.AllowFunnel && parsed.AllowFunnel[matchedKey] === true);
  if (!funnel) {
    return {
      ok: false,
      host,
      proxy,
      funnel: false,
      reason: `Funnel is off for ${matchedKey}`,
    };
  }
  return { ok: true, host, proxy, funnel: true, reason: "ok" };
}

function createLogger({ logFile = defaultLogFile(), maxBytes = DEFAULT_LOG_MAX_BYTES, now = () => new Date() } = {}) {
  function rotateIfNeeded() {
    try {
      const stat = fs.statSync(logFile);
      if (stat.size >= maxBytes) {
        const backup = `${logFile}.1`;
        try {
          fs.unlinkSync(backup);
        } catch {
          /* no previous backup */
        }
        fs.renameSync(logFile, backup);
      }
    } catch {
      /* file does not exist yet */
    }
  }

  return function log(level, message) {
    const line = `${now().toISOString()} [${level}] ${redact(message)}\n`;
    fs.mkdirSync(path.dirname(logFile), { recursive: true });
    rotateIfNeeded();
    fs.appendFileSync(logFile, line, "utf8");
    return line;
  };
}

function createWatchdogState() {
  return {
    consecutiveFailures: 0,
    consecutiveRestartFailures: 0,
    nextRestartAllowedAt: 0,
    alertedForOutage: false,
    consecutiveTailscaleHttpsFailures: 0,
  };
}

function formatDuration(ms) {
  const sec = Math.max(1, Math.round(ms / 1000));
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  return rem ? `${min}m ${rem}s` : `${min}m`;
}

async function checkHealthUrl(url, { fetchImpl = fetch, timeoutMs = DEFAULT_HEALTH_TIMEOUT_MS, now = Date.now } = {}) {
  const startedAt = now();
  try {
    const response = await fetchImpl(url, {
      method: "GET",
      signal: AbortSignal.timeout(timeoutMs),
    });
    const elapsedMs = Math.max(0, now() - startedAt);
    let body = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    if (response.ok && body && body.ok === true) {
      return { ok: true, status: response.status, elapsedMs, reason: `HTTP ${response.status}` };
    }
    const detail = body?.error ? ` (${redact(body.error)})` : "";
    return {
      ok: false,
      status: response.status,
      elapsedMs,
      reason: `HTTP ${response.status}${detail}`,
    };
  } catch (error) {
    const elapsedMs = Math.max(0, now() - startedAt);
    const cause = error?.cause?.code || error?.code || "";
    const msg = redact(error?.message || error);
    return {
      ok: false,
      status: 0,
      elapsedMs,
      reason: cause && !msg.includes(cause) ? `${msg} (${cause})` : msg || "request failed",
    };
  }
}

async function waitForPortRelease({
  findListeningPids,
  port,
  sleep,
  now,
  timeoutMs = DEFAULT_STOP_WAIT_MS,
  pollMs = 250,
}) {
  const deadline = now() + timeoutMs;
  while (now() < deadline) {
    const remaining = await findListeningPids(port);
    if (!remaining.length) return true;
    await sleep(pollMs);
  }
  return (await findListeningPids(port)).length === 0;
}

async function waitForHealthy({
  healthUrl,
  fetchImpl,
  healthTimeoutMs,
  sleep,
  now,
  timeoutMs = DEFAULT_STARTUP_WAIT_MS,
  pollMs = DEFAULT_STARTUP_POLL_MS,
}) {
  const startedAt = now();
  const deadline = startedAt + timeoutMs;
  let last = { ok: false, reason: "not checked" };
  while (true) {
    last = await checkHealthUrl(healthUrl, {
      fetchImpl,
      timeoutMs: Math.min(healthTimeoutMs, Math.max(1000, deadline - now())),
      now,
    });
    if (last.ok) return { ok: true, waitedMs: Math.max(0, now() - startedAt), check: last };
    if (now() >= deadline) return { ok: false, waitedMs: Math.max(0, now() - startedAt), check: last };
    await sleep(Math.min(pollMs, Math.max(50, deadline - now())));
  }
}

async function checkAndHealTailscale(state, deps, appHealthy) {
  const {
    tailscalePort = DEFAULT_TAILSCALE_PORT,
    port = DEFAULT_PORT,
    getTailscaleServeJson,
    restoreTailscaleRoute,
    fetchImpl = fetch,
    healthTimeoutMs = DEFAULT_HEALTH_TIMEOUT_MS,
    now = Date.now,
    log = () => {},
  } = deps;

  if (typeof getTailscaleServeJson !== "function") {
    return { ok: true, skipped: true };
  }

  let rawJson;
  try {
    rawJson = await getTailscaleServeJson();
  } catch (error) {
    log("TAILSCALE", `status check failed: ${redact(error?.message || error)}`);
    return { ok: false, restored: false, reason: redact(error?.message || error) };
  }

  const inspection = inspectTailscaleServeConfig(rawJson, { tailscalePort, targetPort: port });
  if (!inspection.ok) {
    log(
      "TAILSCALE",
      `8443 route down (${inspection.reason}) — restoring via tailscale funnel --bg --https=${tailscalePort} --yes http://127.0.0.1:${port}`,
    );
    try {
      await restoreTailscaleRoute({ tailscalePort, targetPort: port });
      const verifyJson = await getTailscaleServeJson();
      const verified = inspectTailscaleServeConfig(verifyJson, { tailscalePort, targetPort: port });
      if (verified.ok) {
        state.consecutiveTailscaleHttpsFailures = 0;
        log(
          "TAILSCALE",
          `RESTORED https://${verified.host}:${tailscalePort} (Funnel on) -> ${verified.proxy}`,
        );
        return { ok: true, restored: true, host: verified.host };
      }
      log("TAILSCALE", `RESTORE FAILED — still invalid after funnel command (${verified.reason})`);
      return { ok: false, restored: false, reason: verified.reason };
    } catch (error) {
      const msg = redact(error?.message || error);
      log("TAILSCALE", `RESTORE FAILED — ${msg}`);
      return { ok: false, restored: false, reason: msg };
    }
  }

  if (!appHealthy || !inspection.host) {
    log(
      "TAILSCALE",
      `config=OK (https://${inspection.host || "tailnet"}:${tailscalePort} Funnel -> ${inspection.proxy}; HTTPS probe deferred while app is down)`,
    );
    return { ok: true, restored: false, host: inspection.host };
  }

  const httpsUrl = `https://${inspection.host}:${tailscalePort}/api/health`;
  const probe = await checkHealthUrl(httpsUrl, { fetchImpl, timeoutMs: healthTimeoutMs, now });
  if (probe.ok) {
    state.consecutiveTailscaleHttpsFailures = 0;
    log(
      "TAILSCALE",
      `OK https://${inspection.host}:${tailscalePort}/api/health (${probe.status}, ${probe.elapsedMs}ms, Funnel -> ${inspection.proxy})`,
    );
    return { ok: true, restored: false, host: inspection.host };
  }

  state.consecutiveTailscaleHttpsFailures += 1;
  if (state.consecutiveTailscaleHttpsFailures < 2) {
    log(
      "TAILSCALE",
      `HTTPS probe failed (${probe.reason}, ${state.consecutiveTailscaleHttpsFailures}/2 — will re-apply route if next check also fails)`,
    );
    return { ok: false, restored: false, host: inspection.host, reason: probe.reason };
  }

  log(
    "TAILSCALE",
    `HTTPS probe failed twice while local app is healthy (${probe.reason}) — re-applying tailscale funnel --bg --https=${tailscalePort} --yes http://127.0.0.1:${port}`,
  );
  try {
    await restoreTailscaleRoute({ tailscalePort, targetPort: port });
    const recheck = await checkHealthUrl(httpsUrl, { fetchImpl, timeoutMs: healthTimeoutMs, now });
    if (recheck.ok) {
      state.consecutiveTailscaleHttpsFailures = 0;
      log("TAILSCALE", `RESTORED https://${inspection.host}:${tailscalePort}/api/health (${recheck.status})`);
      return { ok: true, restored: true, host: inspection.host };
    }
    log("TAILSCALE", `RESTORE FAILED — HTTPS probe still failing (${recheck.reason})`);
    return { ok: false, restored: false, host: inspection.host, reason: recheck.reason };
  } catch (error) {
    const msg = redact(error?.message || error);
    log("TAILSCALE", `RESTORE FAILED — ${msg}`);
    return { ok: false, restored: false, host: inspection.host, reason: msg };
  }
}

/**
 * Runs one watchdog check cycle:
 * 1. Probe http://localhost:3001/api/health
 * 2. Restart via start-bosslisters.vbs after 2 consecutive failures (stopping ONLY port 3001 listener PIDs)
 * 3. Back off and send one alert via lib/checker/alerts.js after 3 failed restarts
 * 4. Verify and restore Tailscale 8443 Funnel route if dropped
 */
async function runCheckCycle(state, deps = {}) {
  const {
    healthUrl = DEFAULT_HEALTH_URL,
    port = DEFAULT_PORT,
    failuresBeforeRestart = DEFAULT_FAILURES_BEFORE_RESTART,
    restartsBeforeBackoff = DEFAULT_RESTARTS_BEFORE_BACKOFF,
    backoffSchedule = DEFAULT_BACKOFF_MS,
    healthTimeoutMs = DEFAULT_HEALTH_TIMEOUT_MS,
    startupWaitMs = DEFAULT_STARTUP_WAIT_MS,
    startupPollMs = DEFAULT_STARTUP_POLL_MS,
    stopWaitMs = DEFAULT_STOP_WAIT_MS,
    fetchImpl = fetch,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now = Date.now,
    findListeningPids = async () => [],
    stopPid = async () => {},
    launchApp = async () => {},
    sendAlert = sendCheckerAlert,
    markAlertOk = markCheckerAlertOk,
    alertStateFile = defaultAlertStateFile(deps.env),
    env = process.env,
    log = () => {},
  } = deps;

  const check = await checkHealthUrl(healthUrl, { fetchImpl, timeoutMs: healthTimeoutMs, now });
  let appHealthy = check.ok;
  let restarted = false;
  let restartSucceeded = false;
  let alertOutcome = null;

  if (check.ok) {
    const wasDown = state.consecutiveFailures > 0 || state.consecutiveRestartFailures > 0;
    log("CHECK", `app=OK ${healthUrl} (${check.status}, ${check.elapsedMs}ms)${wasDown ? " — recovered" : ""}`);
    state.consecutiveFailures = 0;
    state.consecutiveRestartFailures = 0;
    state.nextRestartAllowedAt = 0;
    if (state.alertedForOutage) {
      try {
        markAlertOk(WATCHDOG_ALERT_ID, { env, filePath: alertStateFile });
      } catch {
        /* non-fatal */
      }
      state.alertedForOutage = false;
    }
  } else {
    state.consecutiveFailures += 1;
    if (state.consecutiveFailures < failuresBeforeRestart) {
      log(
        "CHECK",
        `app=FAIL ${healthUrl} (${check.reason}, failures=${state.consecutiveFailures}/${failuresBeforeRestart} — waiting for next check)`,
      );
    } else if (state.nextRestartAllowedAt > now()) {
      const waitLeft = formatDuration(state.nextRestartAllowedAt - now());
      log(
        "CHECK",
        `app=FAIL ${healthUrl} (${check.reason}, backoff active after ${state.consecutiveRestartFailures} failed restarts — next restart try in ${waitLeft})`,
      );
    } else {
      log(
        "CHECK",
        `app=FAIL ${healthUrl} (${check.reason}, failures=${state.consecutiveFailures}/${failuresBeforeRestart} — restarting app)`,
      );
      restarted = true;
      let pids = [];
      try {
        pids = await findListeningPids(port);
      } catch (error) {
        log("RESTART", `Could not inspect port ${port} listeners: ${redact(error?.message || error)}`);
      }
      if (pids.length) {
        log("RESTART", `Stopping port ${port} listener PID(s): ${pids.join(", ")}`);
        for (const pid of pids) {
          try {
            await stopPid(pid);
          } catch (error) {
            log("RESTART", `Stop PID ${pid} warning: ${redact(error?.message || error)}`);
          }
        }
        const released = await waitForPortRelease({
          findListeningPids,
          port,
          sleep,
          now,
          timeoutMs: stopWaitMs,
        });
        if (!released) {
          log("RESTART", `Port ${port} still reported a listener after ${formatDuration(stopWaitMs)}; continuing launch`);
        }
      } else {
        log("RESTART", `No process currently listening on port ${port}`);
      }

      let launchError = null;
      try {
        log("RESTART", "Launching BossListers via scripts/start-bosslisters.vbs");
        await launchApp();
      } catch (error) {
        launchError = redact(error?.message || error);
        log("RESTART", `Launch failed: ${launchError}`);
      }

      const startup = launchError
        ? { ok: false, waitedMs: 0, check: { reason: launchError } }
        : await waitForHealthy({
            healthUrl,
            fetchImpl,
            healthTimeoutMs,
            sleep,
            now,
            timeoutMs: startupWaitMs,
            pollMs: startupPollMs,
          });

      if (startup.ok) {
        restartSucceeded = true;
        appHealthy = true;
        state.consecutiveFailures = 0;
        state.consecutiveRestartFailures = 0;
        state.nextRestartAllowedAt = 0;
        if (state.alertedForOutage) {
          try {
            markAlertOk(WATCHDOG_ALERT_ID, { env, filePath: alertStateFile });
          } catch {
            /* non-fatal */
          }
          state.alertedForOutage = false;
        }
        log(
          "RESTART",
          `OK — BossListers healthy at ${healthUrl} after ${formatDuration(startup.waitedMs)}`,
        );
      } else {
        state.consecutiveRestartFailures += 1;
        const delayMs = backoffDelayMs(state.consecutiveRestartFailures, {
          threshold: restartsBeforeBackoff,
          schedule: backoffSchedule,
        });
        if (delayMs > 0) {
          state.nextRestartAllowedAt = now() + delayMs;
          log(
            "RESTART",
            `FAILED (attempt ${state.consecutiveRestartFailures}) — ${startup.check.reason}; entering backoff, next restart try in ${formatDuration(delayMs)}`,
          );
        } else {
          log(
            "RESTART",
            `FAILED (attempt ${state.consecutiveRestartFailures}/${restartsBeforeBackoff}) — ${startup.check.reason}`,
          );
        }

        if (state.consecutiveRestartFailures >= restartsBeforeBackoff && !state.alertedForOutage) {
          state.alertedForOutage = true;
          try {
            alertOutcome = await sendAlert({
              type: "broken",
              result: {
                id: WATCHDOG_ALERT_ID,
                name: `BossListers app (port ${port})`,
                status: "broken",
                detail: `Health check failed and ${state.consecutiveRestartFailures} restart attempts did not bring ${healthUrl} back (${startup.check.reason}). Watchdog is backing off between retries.`,
                actionUrl: "/checker",
                checkedAt: new Date(now()).toISOString(),
              },
              env,
              fetchImpl,
              filePath: alertStateFile,
            });
            if (alertOutcome?.sent) {
              log("ALERT", "Sent outage alert via existing Checker notification path (lib/checker/alerts.js)");
            } else if (alertOutcome?.duplicate) {
              log("ALERT", "Alert already sent for this outage (deduplicated by lib/checker/alerts.js)");
            } else {
              log("ALERT", `Alert skipped by lib/checker/alerts.js: ${redact(alertOutcome?.reason || "not configured")}`);
            }
          } catch (error) {
            alertOutcome = { sent: false, error: redact(error?.message || error) };
            log("ALERT", `Alert delivery failed: ${alertOutcome.error}`);
          }
        }
      }
    }
  }

  const tailscale = await checkAndHealTailscale(state, deps, appHealthy);
  return { appHealthy, check, restarted, restartSucceeded, alertOutcome, tailscale };
}

module.exports = {
  DEFAULT_PORT,
  DEFAULT_HEALTH_URL,
  DEFAULT_TAILSCALE_PORT,
  DEFAULT_CHECK_INTERVAL_MS,
  DEFAULT_HEALTH_TIMEOUT_MS,
  DEFAULT_FAILURES_BEFORE_RESTART,
  DEFAULT_RESTARTS_BEFORE_BACKOFF,
  DEFAULT_BACKOFF_MS,
  DEFAULT_STARTUP_WAIT_MS,
  DEFAULT_STARTUP_POLL_MS,
  DEFAULT_STOP_WAIT_MS,
  WATCHDOG_ALERT_ID,
  defaultLogDir,
  defaultLogFile,
  defaultAlertStateFile,
  parseListeningPids,
  backoffDelayMs,
  inspectTailscaleServeConfig,
  createLogger,
  createWatchdogState,
  checkHealthUrl,
  runCheckCycle,
};

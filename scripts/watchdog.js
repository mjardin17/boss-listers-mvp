"use strict";
// scripts/watchdog.js
// Long-running self-healing watchdog for BossListers (port 3001) and its
// Tailscale HTTPS 8443 Funnel route. Started on boot/logon by the Windows
// scheduled task "BossListers Watchdog" via scripts/run-watchdog.vbs.
const { execFile } = require("node:child_process");
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const { promisify } = require("node:util");
const { loadEnvConfig } = require("@next/env");

const repoRoot = path.resolve(__dirname, "..");
loadEnvConfig(repoRoot);

const {
  DEFAULT_PORT,
  DEFAULT_HEALTH_URL,
  DEFAULT_TAILSCALE_PORT,
  DEFAULT_CHECK_INTERVAL_MS,
  defaultLogFile,
  defaultAlertStateFile,
  parseListeningPids,
  createLogger,
  createWatchdogState,
  runCheckCycle,
} = require("../lib/buddy/watchdog");

const execFileAsync = promisify(execFile);
const LOCK_PIPE = "\\\\.\\pipe\\BossListers-Watchdog-Lock";
const START_VBS = path.join(repoRoot, "scripts", "start-bosslisters.vbs");

function resolveTailscaleExe() {
  const standard = "C:\\Program Files\\Tailscale\\tailscale.exe";
  return fs.existsSync(standard) ? standard : "tailscale";
}

function resolveWscriptExe() {
  const sysRoot = process.env.SystemRoot || "C:\\Windows";
  const standard = path.join(sysRoot, "System32", "wscript.exe");
  return fs.existsSync(standard) ? standard : "wscript.exe";
}

async function findListeningPids(port = DEFAULT_PORT) {
  const { stdout } = await execFileAsync("netstat.exe", ["-ano"], {
    windowsHide: true,
    timeout: 10000,
    maxBuffer: 4 * 1024 * 1024,
  });
  return parseListeningPids(stdout, port, process.pid);
}

async function stopPid(pid) {
  const numericPid = Number(pid);
  if (!Number.isInteger(numericPid) || numericPid <= 4 || numericPid === process.pid) return;
  try {
    await execFileAsync("taskkill.exe", ["/PID", String(numericPid), "/F"], {
      windowsHide: true,
      timeout: 10000,
    });
  } catch (error) {
    const stderr = String(error?.stderr || error?.message || "");
    if (/not found|not running/i.test(stderr)) return;
    throw error;
  }
}

async function launchApp() {
  await execFileAsync(resolveWscriptExe(), [START_VBS], {
    cwd: repoRoot,
    windowsHide: true,
    timeout: 30000,
  });
}

async function getTailscaleServeJson() {
  const { stdout } = await execFileAsync(resolveTailscaleExe(), ["serve", "status", "--json"], {
    windowsHide: true,
    timeout: 15000,
    maxBuffer: 2 * 1024 * 1024,
  });
  return stdout;
}

async function restoreTailscaleRoute({
  tailscalePort = DEFAULT_TAILSCALE_PORT,
  targetPort = DEFAULT_PORT,
} = {}) {
  await execFileAsync(
    resolveTailscaleExe(),
    ["funnel", "--bg", `--https=${Number(tailscalePort)}`, "--yes", `http://127.0.0.1:${Number(targetPort)}`],
    {
      windowsHide: true,
      timeout: 30000,
    },
  );
}

function acquireSingleInstanceLock(pipePath = LOCK_PIPE) {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", (error) => {
      if (error && error.code === "EADDRINUSE") return resolve(null);
      reject(error);
    });
    server.listen(pipePath, () => resolve(server));
  });
}

async function main() {
  const once = process.argv.includes("--once");
  const port = Number(process.env.BOSSLIS_PORT) || DEFAULT_PORT;
  const healthUrl = process.env.WATCHDOG_HEALTH_URL || `http://localhost:${port}/api/health`;
  const tailscalePort = Number(process.env.WATCHDOG_TAILSCALE_PORT) || DEFAULT_TAILSCALE_PORT;
  const intervalMs = Math.max(5000, Number(process.env.WATCHDOG_INTERVAL_MS) || DEFAULT_CHECK_INTERVAL_MS);
  const logFile = process.env.WATCHDOG_LOG_FILE || defaultLogFile(process.env);
  const alertStateFile = process.env.WATCHDOG_ALERT_STATE_FILE || defaultAlertStateFile(process.env);
  const log = createLogger({ logFile });

  let lockServer = null;
  if (!once) {
    lockServer = await acquireSingleInstanceLock();
    if (!lockServer) {
      log("INFO", `Another BossListers watchdog instance is already running; exiting duplicate (pid=${process.pid})`);
      return;
    }
  }

  let stopping = false;
  let sleepTimer = null;
  let wakeSleep = null;

  const stop = (signal) => {
    if (stopping) return;
    stopping = true;
    log("INFO", `Watchdog stopping on ${signal} (pid=${process.pid})`);
    if (sleepTimer) clearTimeout(sleepTimer);
    if (wakeSleep) wakeSleep();
  };

  process.on("SIGINT", () => stop("SIGINT"));
  process.on("SIGTERM", () => stop("SIGTERM"));

  const interruptibleSleep = (ms) =>
    new Promise((resolve) => {
      if (stopping) return resolve();
      wakeSleep = resolve;
      sleepTimer = setTimeout(() => {
        sleepTimer = null;
        wakeSleep = null;
        resolve();
      }, ms);
    });

  const state = createWatchdogState();
  const deps = {
    healthUrl,
    port,
    tailscalePort,
    findListeningPids,
    stopPid,
    launchApp,
    getTailscaleServeJson,
    restoreTailscaleRoute,
    alertStateFile,
    env: process.env,
    log,
  };

  log(
    "INFO",
    `Watchdog started (pid=${process.pid}, mode=${once ? "once" : "daemon"}, interval=${Math.round(intervalMs / 1000)}s, health=${healthUrl}, tailscalePort=${tailscalePort}, log=${logFile})`,
  );

  try {
    do {
      const cycleStart = Date.now();
      try {
        await runCheckCycle(state, deps);
      } catch (error) {
        log("ERROR", `Watchdog check cycle error: ${String(error?.message || error).slice(0, 300)}`);
      }
      if (once || stopping) break;
      const elapsed = Date.now() - cycleStart;
      const waitMs = Math.max(1000, intervalMs - elapsed);
      await interruptibleSleep(waitMs);
    } while (!stopping);
  } finally {
    if (lockServer) {
      try {
        lockServer.close();
      } catch {
        /* ignore */
      }
    }
  }
}

if (require.main === module) {
  main().catch((error) => {
    try {
      const log = createLogger({ logFile: process.env.WATCHDOG_LOG_FILE || defaultLogFile(process.env) });
      log("FATAL", `Watchdog crashed: ${String(error?.stack || error?.message || error).slice(0, 400)}`);
    } catch {
      /* ignore */
    }
    process.exit(1);
  });
}

module.exports = { findListeningPids, stopPid, launchApp, getTailscaleServeJson, restoreTailscaleRoute };

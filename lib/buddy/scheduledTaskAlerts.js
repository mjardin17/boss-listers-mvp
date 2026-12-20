"use strict";
const { execFileSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const DAY_MS = 24 * 60 * 60 * 1000;
const RUNNING_CODE = 267009; // 0x41301: task is currently running
const ALREADY_RUNNING_REFUSED_POS = 2147946720; // 0x800710E0 unsigned
const ALREADY_RUNNING_REFUSED_NEG = -2147020576; // 0x800710E0 signed

const TASK_LOG_FILES = {
  "\\BossListers Inventory Sync": path.join(process.cwd(), "logs", "inventory-sync-task.log"),
  "\\BossListers Morning Run": path.join(process.cwd(), "logs", "morning-run.log"),
  "\\BossListers Checker": path.join(process.cwd(), "logs", "checker.log"),
  "\\BossListers App": path.join(process.cwd(), "logs", "bosslisters-app.log"),
  "\\BossListers Watchdog": path.join(
    process.env.LOCALAPPDATA || path.join(process.env.USERPROFILE || "", "AppData", "Local"),
    "BossListers",
    "watchdog-bootstrap.log",
  ),
};

function parseCsvLine(line) {
  const fields = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === "," && !inQuotes) {
      fields.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  fields.push(cur);
  return fields;
}

/** Parse `schtasks /query /fo CSV /v` output into header-keyed objects. */
function parseSchtasksCsv(csvText) {
  const lines = String(csvText || "")
    .split(/\r?\n/)
    .filter((l) => l.trim().length > 0);
  if (lines.length < 2) return [];
  const headers = parseCsvLine(lines[0]);
  const rows = [];
  const seen = new Set();
  for (let i = 1; i < lines.length; i += 1) {
    const values = parseCsvLine(lines[i]);
    if (values.length < 2 || values[0] === headers[0]) continue;
    const row = {};
    for (let j = 0; j < headers.length; j += 1) {
      row[headers[j]] = values[j] ?? "";
    }
    const name = row.TaskName || "";
    if (!name || seen.has(name)) continue;
    seen.add(name);
    rows.push(row);
  }
  return rows;
}

function defaultReadLogError(taskName) {
  const logPath = TASK_LOG_FILES[taskName];
  if (!logPath) return "";
  try {
    if (!fs.existsSync(logPath)) return "";
    const lines = fs.readFileSync(logPath, "utf8").trim().split(/\r?\n/).filter(Boolean);
    const errLine = [...lines].reverse().find((l) => /error|fail|exception|unhandled/i.test(l));
    return (errLine || lines[lines.length - 1] || "").slice(0, 180);
  } catch {
    return "";
  }
}

/**
 * Return Buddy / Needs Josh alert objects for any BossListers scheduled task
 * that failed within the last 24 hours.
 */
function findFailedScheduledTasks({
  tasks = [],
  nowMs = Date.now(),
  windowMs = DAY_MS,
  readLogError = defaultReadLogError,
} = {}) {
  const alerts = [];
  for (const task of tasks) {
    const name = String(task.TaskName || "");
    if (!/^\\BossListers/i.test(name)) continue;
    const lastRunMs = Date.parse(task["Last Run Time"] || "");
    if (!Number.isFinite(lastRunMs) || nowMs - lastRunMs > windowMs) continue;
    const code = Number(task["Last Result"]);
    if (!Number.isFinite(code) || code === 0 || code === RUNNING_CODE) continue;
    const isAlreadyRunningRefused =
      (code === ALREADY_RUNNING_REFUSED_POS || code === ALREADY_RUNNING_REFUSED_NEG) &&
      String(task.Status || "").toLowerCase() === "running";
    if (isAlreadyRunningRefused) continue;

    const shortName = name.replace(/^\\/, "");
    const logHint = readLogError(name);
    alerts.push({
      id: `task-${shortName.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
      kind: "setting",
      title: `Scheduled task failed: ${shortName} (exit ${code})`,
      why: logHint
        ? `Last run at ${task["Last Run Time"]} failed with code ${code}: ${logHint}`
        : `Last run at ${task["Last Run Time"]} failed with result code ${code}.`,
      actionUrl: "/buddy-live",
    });
  }
  return alerts;
}

function collectScheduledTaskAlerts({
  nowMs = Date.now(),
  platform = process.platform,
  runSchtasks = () =>
    execFileSync("schtasks", ["/query", "/fo", "CSV", "/v"], {
      encoding: "utf8",
      timeout: 8000,
      windowsHide: true,
    }),
  readLogError = defaultReadLogError,
} = {}) {
  if (platform !== "win32") return [];
  try {
    const csv = runSchtasks();
    const tasks = parseSchtasksCsv(csv);
    return findFailedScheduledTasks({ tasks, nowMs, readLogError });
  } catch {
    return [];
  }
}

module.exports = {
  parseSchtasksCsv,
  findFailedScheduledTasks,
  collectScheduledTaskAlerts,
};

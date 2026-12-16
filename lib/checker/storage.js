"use strict";
const fs = require("node:fs");
const path = require("node:path");
const TABLE = "checker_results";
const MISSING_TABLE = /does not exist|schema cache|42P01|PGRST205/i;

function localResultsPath(filePath) {
  return filePath || process.env.CHECKER_RESULTS_FILE || path.join(process.cwd(), "data", "checker-results.json");
}
function localHeartbeatPath(filePath, resultsPath) {
  return filePath || process.env.CHECKER_HEARTBEAT_FILE || `${resultsPath || localResultsPath()}-heartbeat.json`;
}
function readDocument(filePath) {
  try {
    const text = fs.readFileSync(filePath, "utf8");
    const data = JSON.parse(text);
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Invalid Checker file shape.");
    return data;
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw new Error("Checker local history could not be read.");
  }
}
function writeDocument(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(tempPath, JSON.stringify(data, null, 2), { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tempPath, filePath);
  } finally {
    try { fs.unlinkSync(tempPath); } catch { /* already renamed or cleaned */ }
  }
}
function tenantEntry(filePath, tenantId) {
  const document = readDocument(filePath);
  const entry = document?.tenants?.[String(tenantId)] || {};
  return { document, entry };
}
function localResultSnapshot(tenantId, resultsFilePath, heartbeatFilePath, reason) {
  const resultsPath = localResultsPath(resultsFilePath);
  const heartbeatPath = localHeartbeatPath(heartbeatFilePath, resultsPath);
  const { entry: resultEntry } = tenantEntry(resultsPath, tenantId);
  const { entry: heartbeatEntry } = tenantEntry(heartbeatPath, tenantId);
  return {
    available: true,
    source: "local",
    reason: reason || "Checker history is being saved to a local file until the results table is available.",
    results: resultEntry.results && typeof resultEntry.results === "object" ? resultEntry.results : {},
    lastRunAt: heartbeatEntry.lastRunAt || resultEntry.lastRunAt || null,
  };
}
function isCheckerStale(lastRunAt, now = Date.now()) {
  const stamp = Date.parse(lastRunAt || "");
  return !Number.isFinite(stamp) || now - stamp >= 3 * 60 * 60 * 1000;
}
function maxCheckedAt(results) {
  return Object.values(results || {}).reduce((latest, result) => {
    const stamp = Date.parse(result?.checkedAt || "");
    return Number.isFinite(stamp) && (!latest || stamp > Date.parse(latest)) ? new Date(stamp).toISOString() : latest;
  }, null);
}
function localTenantDocument(filePath, tenantId) {
  const { document } = tenantEntry(filePath, tenantId);
  return document || { version: 1, tenants: {} };
}
function writeHeartbeat(tenantId, lastRunAt, { resultsFilePath, heartbeatFilePath, verifiedIds } = {}) {
  const resultsPath = localResultsPath(resultsFilePath);
  const filePath = localHeartbeatPath(heartbeatFilePath, resultsPath);
  const document = localTenantDocument(filePath, tenantId);
  document.version = 1;
  document.tenants = document.tenants || {};
  document.tenants[String(tenantId)] = {
    ...(document.tenants[String(tenantId)] || {}),
    lastRunAt,
    ...(Array.isArray(verifiedIds) ? { verifiedIds } : {}),
  };
  writeDocument(filePath, document);
}
function saveLocalResults(tenantId, results, lastRunAt, { resultsFilePath, heartbeatFilePath } = {}) {
  const filePath = localResultsPath(resultsFilePath);
  const document = localTenantDocument(filePath, tenantId);
  const key = String(tenantId);
  const previous = document.tenants[key] || {};
  const merged = { ...(previous.results || {}) };
  for (const result of results) merged[result.id] = result;
  document.version = 1;
  document.tenants = document.tenants || {};
  document.tenants[key] = { results: merged, lastRunAt };
  writeDocument(filePath, document);
  const verifiedIds = results.filter((result) => result.connectedBefore === true && /^(channel|social):/.test(result.id)).map((result) => result.id);
  writeHeartbeat(tenantId, lastRunAt, { resultsFilePath, heartbeatFilePath, verifiedIds });
}
async function loadResults(db, tenantId, options = {}) {
  if (!tenantId) throw new Error("Checker tenant is required.");
  if (!db) return localResultSnapshot(tenantId, options.resultsFilePath, options.heartbeatFilePath, "Checker history table is not configured. Using local results.");
  let response;
  try {
    response = await db.from(TABLE).select("id,status,detail,checked_at,duration_ms,last_successful_at,consecutive_failures,group_name,name,action_url").eq("tenant_id", tenantId);
  } catch {
    throw new Error("Checker history could not be read.");
  }
  const { data, error } = response || {};
  if (error) {
    if (MISSING_TABLE.test(`${error.code || ""} ${error.message || ""}`)) {
      return localResultSnapshot(tenantId, options.resultsFilePath, options.heartbeatFilePath, "Checker history table is not installed yet. Using local results.");
    }
    throw new Error("Checker history could not be read.");
  }
  const results = Object.fromEntries((data || []).map((row) => [row.id, {
    id: row.id, status: row.status, detail: row.detail, checkedAt: row.checked_at,
    durationMs: row.duration_ms, lastSuccessfulAt: row.last_successful_at,
    consecutiveFailures: row.consecutive_failures, group: row.group_name,
    name: row.name, actionUrl: row.action_url,
  }]));
  const heartbeatPath = localHeartbeatPath(options.heartbeatFilePath, localResultsPath(options.resultsFilePath));
  const { entry: heartbeat } = tenantEntry(heartbeatPath, tenantId);
  const verifiedIds = new Set(Array.isArray(heartbeat.verifiedIds) ? heartbeat.verifiedIds : []);
  for (const [id, result] of Object.entries(results)) result.connectedBefore = verifiedIds.has(id) || Boolean(result.lastSuccessfulAt);
  return { available: true, source: "database", reason: null, results, lastRunAt: heartbeat.lastRunAt || maxCheckedAt(results) };
}
async function saveResults(db, tenantId, results, options = {}) {
  if (!tenantId) throw new Error("Checker tenant is required.");
  const lastRunAt = options.lastRunAt || maxCheckedAt(Object.fromEntries(results.map((result) => [result.id, result]))) || new Date().toISOString();
  if (!db) {
    saveLocalResults(tenantId, results, lastRunAt, options);
    return { available: true, source: "local", reason: "Checker history table is not configured. Using local results.", lastRunAt };
  }
  const rows = results.map((item) => ({
    tenant_id: tenantId, id: item.id, status: item.status, detail: item.detail,
    checked_at: item.checkedAt, duration_ms: item.durationMs,
    last_successful_at: item.lastSuccessfulAt, consecutive_failures: item.consecutiveFailures,
    group_name: item.group, name: item.name, action_url: item.actionUrl,
  }));
  if (rows.length) {
    let response;
    try { response = await db.from(TABLE).upsert(rows, { onConflict: "tenant_id,id" }); }
    catch { throw new Error("Checker results could not be saved."); }
    const { error } = response || {};
    if (error) {
      if (MISSING_TABLE.test(`${error.code || ""} ${error.message || ""}`)) {
        saveLocalResults(tenantId, results, lastRunAt, options);
        return { available: true, source: "local", reason: "Checker history table is not installed yet. Using local results.", lastRunAt };
      }
      throw new Error("Checker results could not be saved.");
    }
  }
  // The table is authoritative for results when present. The local heartbeat
  // is a tiny sidecar so the owner's Windows PC can report a stopped schedule.
  const verifiedIds = results.filter((result) => result.connectedBefore === true && /^(channel|social):/.test(result.id)).map((result) => result.id);
  writeHeartbeat(tenantId, lastRunAt, { ...options, verifiedIds });
  return { available: true, source: "database", reason: null, lastRunAt };
}
module.exports = { TABLE, localResultsPath, localHeartbeatPath, isCheckerStale, loadResults, saveResults };

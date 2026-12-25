"use strict";
const fs = require("node:fs");
const path = require("node:path");
function safe(value) { return String(value || "Check the Checker page for details.").replace(/(?:bearer\s+)[\w.-]+/ig, "[hidden]").replace(/[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/g, "[hidden]").slice(0, 240); }
function statePath(env = process.env) { return env.CHECKER_ALERT_STATE_FILE || path.join(env.DATA_DIR || path.join(process.cwd(), "data"), "checker-alert-state.json"); }
function readState(filePath) {
  try { const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")); return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {}; }
  catch (error) { if (error?.code === "ENOENT") return {}; throw new Error("Checker alert state could not be read."); }
}
function writeState(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const temp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  try { fs.writeFileSync(temp, JSON.stringify(value, null, 2), { encoding: "utf8", mode: 0o600 }); fs.renameSync(temp, filePath); }
  finally { try { fs.unlinkSync(temp); } catch { /* renamed */ } }
}

// The same process can be asked by cron and Buddy at once. Serialize reads and
// writes for one state file so concurrent sends cannot overwrite each other.
const stateLocks = new Map();
function withStateLock(filePath, action) {
  const key = path.resolve(filePath);
  const previous = stateLocks.get(key) || Promise.resolve();
  const pending = previous.catch(() => {}).then(action);
  stateLocks.set(key, pending);
  const clear = () => { if (stateLocks.get(key) === pending) stateLocks.delete(key); };
  pending.then(clear, clear);
  return pending;
}

function timestamp(value) { if (value == null || value === "") return NaN; const date = new Date(value); return Number.isFinite(date.getTime()) ? date.getTime() : NaN; }
function severityRank(result = {}) {
  if (Number.isFinite(Number(result.severity))) return Number(result.severity);
  const label = String(result.severity || result.priority || result.status || "").toLowerCase();
  return ({ info: 0, low: 1, warning: 2, checking_again: 2, broken: 3, expired: 3, high: 4, critical: 5, urgent: 5 })[label] || 1;
}
function absoluteActionUrl(result, env = process.env) {
  const raw = String(result?.actionUrl || "/checker");
  if (/^https:\/\//i.test(raw)) return raw;
  const candidate = String([env.APP_URL, env.NEXT_PUBLIC_APP_URL, env.NEXT_PUBLIC_BASE_URL, env.RENDER_EXTERNAL_URL, env.VERCEL_PROJECT_PRODUCTION_URL, env.VERCEL_URL].find((value) => String(value || "").trim()) || "").trim();
  if (!candidate) return raw;
  try { return new URL(raw, /^https?:\/\//i.test(candidate) ? candidate : `https://${candidate}`).href; }
  catch { return raw; }
}
function alertMessage(type, result, env = process.env) {
  const broken = type === "broken";
  const action = absoluteActionUrl(result, env);
  if (result?.postingAccount) {
    const label = safe(result.name || "Posting account");
    if (type === "recovered") return {
      subject: `BossListers: ${label} is working again`,
      text: `${label} is working again. No action is needed.\n\nBossListers checked the saved login; nothing was posted.`,
    };
    return {
      subject: `BossListers: ${label} login needs attention`,
      text: `${safe(result.detail)}\n\nTap once to reconnect: ${action}\n\nBossListers checked the saved login; nothing was posted.`,
    };
  }
  if (type === "warning")
    return {
      subject: `BossListers: ${safe(result.name)}`,
      text: `${safe(result.detail)}\n\nOne action: tap ${action} to reconnect or follow the next step.\n\nBossListers only warns — nothing was refunded, cancelled, messaged or answered for you.`,
    };
  return {
    subject: broken ? `Checker: ${safe(result.name)} needs attention` : `Checker: ${safe(result.name)} is working again`,
    text: broken
      ? `Checker found a problem after two consecutive checks.\n\nWhat broke: ${safe(result.name)}. ${safe(result.detail)}\n\nOne action: tap ${action} to reconnect or follow the next step.\n\nChecker is read-only; this alert does not change your listings or stock.`
      : `Checker recovery: ${safe(result.name)} passed its read-only check again.\n\nNo action is needed.\n\nLast checked: ${result.checkedAt || "unknown"}`,
  };
}
async function sendCheckerAlert({ type, result, env = process.env, fetchImpl = fetch, filePath = statePath(env), now = Date.now(), repeatAfterMs = null, requirePreviousStatus = null }) {
  if (!['broken', 'recovered', 'warning'].includes(type) || !result?.id) return { sent: false, skipped: true };
  if (![env.RESEND_API_KEY, env.STOCK_ALERT_FROM_EMAIL, env.CHECKER_ALERT_EMAIL].every((value) => String(value || "").trim())) return { sent: false, skipped: true, reason: "Set CHECKER_ALERT_EMAIL, RESEND_API_KEY, and STOCK_ALERT_FROM_EMAIL to enable Checker email alerts." };
  return withStateLock(filePath, async () => {
    const state = readState(filePath);
    const key = String(result.id);
    const previous = state[key];
    if (requirePreviousStatus && previous?.status !== requirePreviousStatus) return { sent: false, skipped: true };
    const rank = severityRank(result);
    const nowMs = timestamp(now);
    const sentAt = new Date(Number.isFinite(nowMs) ? nowMs : Date.now()).toISOString();
    const daily = Number.isFinite(repeatAfterMs) && repeatAfterMs > 0;
    // The calendar date in this fingerprint also gives Resend a stable key for
    // overlapping hourly/manual calls; local state enforces a full 24h window.
    const fingerprint = daily ? `${sentAt.slice(0, 10)}:${type}` : `${type}:${rank}:${result.lastSuccessfulAt || result.checkedAt || ""}`;
    if (daily) {
      const last = timestamp(previous?.lastByType?.[type] || (previous?.status === type ? previous.sentAt : null));
      if (Number.isFinite(last) && Date.parse(sentAt) - last < repeatAfterMs) return { sent: false, duplicate: true };
      if (type === "recovered" && previous?.status === type) return { sent: false, duplicate: true };
    } else if (previous?.status === type && !(type === "broken" && rank > Number(previous.severity || 0))) {
      // Generic Checker still resends when a broken issue worsens.
      return { sent: false, duplicate: true };
    }
    const message = alertMessage(type, result, env);
    const response = await fetchImpl("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json", "Idempotency-Key": `boss-checker-${Buffer.from(key).toString("hex")}-${Buffer.from(fingerprint).toString("hex").slice(0, 24)}` },
      body: JSON.stringify({ from: env.STOCK_ALERT_FROM_EMAIL, to: [env.CHECKER_ALERT_EMAIL], subject: message.subject, text: message.text }),
      signal: AbortSignal.timeout(12000),
    });
    if (!response.ok) throw new Error(`Checker alert delivery returned HTTP ${response.status}`);
    // Re-read after delivery: another process may have updated different keys.
    const latest = readState(filePath);
    const latestPrevious = latest[key] || previous || {};
    latest[key] = { status: type, severity: rank, fingerprint, sentAt, ...(daily ? { lastByType: { ...latestPrevious.lastByType, [type]: sentAt } } : {}), ...(daily && result.postingAccount && result.actionUrl ? { actionUrl: result.actionUrl } : {}) };
    writeState(filePath, latest);
    return { sent: true };
  });
}

/**
 * The hourly eBay warning pass: each warning key is emailed at most once
 * (the state file remembers every stage that already went out), so the 24 and
 * 72 hour no-scan warnings and the open/48/24/6 hour deadline warnings each
 * fire exactly once per issue or order.
 */
async function sendWarningAlerts(warnings, { env = process.env, filePath = statePath(env), fetchImpl = fetch } = {}) {
  const sent = [];
  const duplicate = [];
  const notSent = [];
  for (const warning of Array.isArray(warnings) ? warnings : []) {
    if (!warning?.key) continue;
    try {
      const outcome = await sendCheckerAlert({
        type: "warning",
        result: {
          id: warning.key,
          name: warning.label || "eBay warning",
          detail: warning.text,
          actionUrl: warning.url,
          checkedAt: new Date().toISOString(),
        },
        env,
        filePath,
        fetchImpl,
      });
      if (outcome.sent) sent.push(warning.key);
      else if (outcome.duplicate) duplicate.push(warning.key);
      else notSent.push({ key: warning.key, reason: outcome.reason || "skipped" });
    } catch (error) {
      notSent.push({ key: warning.key, reason: String(error?.message || error).slice(0, 120) });
    }
  }
  return { sent, duplicate, notSent };
}

/**
 * Remember that a warning key is fine again (used when eBay reads succeed
 * after a failed read), so the next real failure emails the owner once more.
 */
function markCheckerAlertOk(key, { env = process.env, filePath = statePath(env) } = {}) {
  if (!key) return false;
  try {
    const state = readState(filePath);
    state[key] = { status: "ok", sentAt: new Date().toISOString() };
    writeState(filePath, state);
    return true;
  } catch {
    return false;
  }
}
module.exports = { statePath, readState, alertMessage, sendCheckerAlert, sendWarningAlerts, markCheckerAlertOk };

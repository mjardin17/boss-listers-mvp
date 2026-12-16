"use strict";
const { REGISTRY } = require("./registry");
const BUSY = /timeout|network|socket|ECONN|fetch failed|rate.?limit|temporar|unavailable|429|5\d\d/i;
const safeText = (value) => String(value || "Check did not provide details.").replace(/(?:bearer\s+)[\w.-]+/ig, "[hidden]").replace(/[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/g, "[buyer email hidden]").replace(/\b\d{6,}\b/g, "[hidden]").slice(0, 240);
let active = null;
function resultShape(entry, status, detail, previous = {}, now = new Date(), durationMs = 0) {
  const good = status === "working";
  return { id: entry.id, name: entry.name, group: entry.group, status, checkedAt: now.toISOString(), durationMs,
    detail: safeText(detail), lastSuccessfulAt: good ? now.toISOString() : previous.lastSuccessfulAt || null,
    consecutiveFailures: good ? 0 : (previous.consecutiveFailures || 0) + (status === "broken" ? 1 : 0),
    actionUrl: entry.channelId ? `/connected-accounts?connect=${encodeURIComponent(entry.channelId)}` : entry.path || "/connected-accounts" };
}
async function bounded(fn, timeoutMs) {
  let timer;
  try { return await Promise.race([Promise.resolve().then(fn), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("Check timed out")), timeoutMs); })]); }
  finally { clearTimeout(timer); }
}
async function runChecker({ probes = {}, previous = {}, now = () => new Date(), timeoutMs = 12000, force = false, persist = async () => {}, onTransition = async () => {} } = {}) {
  if (active) return { skipped: true, reason: "A checker run is already in progress.", results: [] };
  active = (async () => {
    const results = [];
    for (const entry of REGISTRY) {
      const probe = probes[entry.id];
      const before = previous[entry.id] || {};
      const interval = entry.checkType === "dry_run" ? 24 * 60 * 60 * 1000 : entry.checkType === "live_read" && ["Connections","Selling channels","Social connections"].includes(entry.group) ? 60 * 60 * 1000 : 6 * 60 * 60 * 1000;
      const checkedAt = Date.parse(before.checkedAt || "");
      if (!force && Number.isFinite(checkedAt) && Date.now() - checkedAt < interval) {
        results.push({ ...before, id:entry.id, name:entry.name, group:entry.group, actionUrl:before.actionUrl || (entry.channelId ? `/connected-accounts?connect=${encodeURIComponent(entry.channelId)}` : entry.path || "/connected-accounts") });
        continue;
      }
      if (!probe) {
        const status = entry.checkType === "cannot_check" ? "cannot_check" : entry.channelId && ["etsy", "tiktok-shop"].includes(entry.channelId) ? "not_connected" : "cannot_check";
        const reason = entry.reason || (status === "not_connected" ? "This shop is not connected; no broken connection is being reported." : "This capability has no safe configured check in this run.");
        results.push(resultShape(entry, status, reason, before, now()));
        continue;
      }
      const started = Date.now(); let outcome; let attempts = 0;
      for (; attempts < 2; attempts++) {
        try { outcome = await bounded(() => probe({ entry, retry: attempts > 0 }), timeoutMs); break; }
        catch (error) { outcome = { ok: false, detail: BUSY.test(String(error?.message || error)) ? "The service was busy or unreachable." : "The check could not be completed." }; if (!BUSY.test(String(error?.message || error)) || attempts) break; }
      }
      if (outcome?.ok === false && attempts === 0 && BUSY.test(String(outcome?.detail || ""))) {
        attempts += 1;
        try { outcome = await bounded(() => probe({ entry, retry:true }), timeoutMs); }
        catch { outcome = { ok:false, detail:"The service remained busy or unreachable after one retry." }; }
      }
      if (outcome?.notConnected) {
        if (before.status === "broken") await onTransition({ type:"recovered", result:{ ...before, id:entry.id, name:entry.name, checkedAt:now().toISOString() } });
        const result = resultShape(entry, "not_connected", "This account is not connected yet.", before, now(), Date.now() - started);
        result.consecutiveFailures = 0;
        results.push(result); continue;
      }
      if (outcome?.cannotCheck) {
        results.push(resultShape(entry, "cannot_check", outcome.detail || "This capability cannot be checked safely.", before, now(), Date.now() - started)); continue;
      }
      const ok = outcome?.ok === true;
      const failures = ok ? 0 : (Number(before.consecutiveFailures) || 0) + 1;
      const status = ok ? "working" : failures >= 2 ? "broken" : "waiting_on_owner";
      const result = resultShape(entry, status, outcome?.detail || (ok ? "Read-only check passed." : "The check did not pass; it will be checked again before being marked broken."), { ...before, consecutiveFailures: failures }, now(), Date.now() - started);
      result.consecutiveFailures = failures;
      results.push(result);
      if (status === "broken" && before.status !== "broken") await onTransition({ type: "broken", result });
      if (ok && before.status === "broken") await onTransition({ type: "recovered", result });
    }
    try { await persist(results); } catch { /* Missing storage is surfaced by the caller's storage status. */ }
    return { skipped: false, checkedAt: now().toISOString(), results };
  })();
  try { return await active; } finally { active = null; }
}
module.exports = { runChecker, safeText, bounded };

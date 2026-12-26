"use strict";
const { REGISTRY } = require("./registry");
const BUSY = /timeout|network|socket|ECONN|fetch failed|rate.?limit|temporar|unavailable|429|5\d\d/i;
const safeText = (value) => String(value || "Check did not provide details.").replace(/(?:bearer\s+)[\w.-]+/ig, "[hidden]").replace(/[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/g, "[buyer email hidden]").replace(/\b\d{6,}\b/g, "[hidden]").slice(0, 240);
let active = null;
const freeReadCache = new Map();
const VERIFIED_ACCOUNT_CHANNELS = new Set(["ebay", "etsy", "amazon", "tiktok-shop", "whatnot"]);
function isVerifiedAccountTransition(result) {
  if (result?.connectedBefore !== true || typeof result.id !== "string") return false;
  if (result.id.startsWith("channel:")) return VERIFIED_ACCOUNT_CHANNELS.has(result.id.slice("channel:".length));
  return result.id.startsWith("social:");
}
function channelActionUrl(entry) {
  if (!entry.channelId) return entry.path || "/connected-accounts";
  const stationPath = require("../../lib/keyStationSites").keyStationPathFor(entry.channelId, "reconnect");
  return stationPath !== "/connected-accounts" ? stationPath : `/connected-accounts?connect=${encodeURIComponent(entry.channelId)}`;
}
function resultShape(entry, status, detail, previous = {}, now = new Date(), durationMs = 0) {
  const good = status === "working";
  return { id: entry.id, name: entry.name, group: entry.group, status, checkedAt: now.toISOString(), durationMs,
    detail: safeText(detail), lastSuccessfulAt: good ? now.toISOString() : previous.lastSuccessfulAt || null,
    consecutiveFailures: good ? 0 : (previous.consecutiveFailures || 0) + (status === "broken" ? 1 : 0),
    connectedBefore: good || Boolean(previous.connectedBefore || previous.lastSuccessfulAt),
    actionUrl: channelActionUrl(entry) };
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
      const interval = entry.checkType === "dry_run" ? 24 * 60 * 60 * 1000 : entry.checkType === "live_read" && ["Connections","Selling channels","Social connections","Free live reads"].includes(entry.group) ? 60 * 60 * 1000 : 6 * 60 * 60 * 1000;
      const checkedAt = Date.parse(before.checkedAt || "");
      const memoryRead = entry.group === "Free live reads" ? freeReadCache.get(entry.id) : null;
      if (memoryRead && Date.now() - memoryRead.at < interval) {
        results.push(memoryRead.result);
        continue;
      }
      const unconfirmedFailure = ["checking_again", "broken"].includes(before.status) && !before.connectedBefore && !before.lastSuccessfulAt;
      if (probe && !unconfirmedFailure && (!force || entry.group === "Free live reads") && Number.isFinite(checkedAt) && Date.now() - checkedAt < interval) {
        results.push({ ...before, id:entry.id, name:entry.name, group:entry.group, actionUrl:before.actionUrl || channelActionUrl(entry) });
        continue;
      }
      if (!probe) {
        const status = entry.checkType === "cannot_check" ? "cannot_check" : entry.channelId && ["etsy", "tiktok-shop"].includes(entry.channelId) ? "not_connected" : "cannot_check";
        const reason = entry.reason || (status === "not_connected" ? "This shop is not connected; no broken connection is being reported." : "This capability has no safe configured check in this run.");
        const result = resultShape(entry, status, reason, before, now());
        result.consecutiveFailures = 0;
        if (entry.checkType === "cannot_check") result.connectedBefore = false;
        results.push(result);
        continue;
      }
      const started = Date.now(); let outcome; let attempts = 0;
      for (; attempts < (entry.group === "Free live reads" ? 1 : 2); attempts++) {
        try { outcome = await bounded(() => probe({ entry, retry: attempts > 0 }), timeoutMs); break; }
        catch (error) { outcome = { ok: false, detail: BUSY.test(String(error?.message || error)) ? "The service was busy or unreachable." : "The check could not be completed." }; if (!BUSY.test(String(error?.message || error)) || attempts) break; }
      }
      if (entry.group !== "Free live reads" && outcome?.ok === false && attempts === 0 && BUSY.test(String(outcome?.detail || ""))) {
        attempts += 1;
        try { outcome = await bounded(() => probe({ entry, retry:true }), timeoutMs); }
        catch { outcome = { ok:false, detail:"The service remained busy or unreachable after one retry." }; }
      }
      if (outcome?.notConnected) {
        if (before.status === "broken" && (before.connectedBefore || before.lastSuccessfulAt)) await onTransition({ type:"recovered", result:{ ...before, id:entry.id, name:entry.name, checkedAt:now().toISOString() } });
        const result = resultShape(entry, "not_connected", "This account is not connected yet.", before, now(), Date.now() - started);
        result.consecutiveFailures = 0;
        result.connectedBefore = false;
        results.push(result); continue;
      }
      if (outcome?.cannotCheck) {
        const result = resultShape(entry, "cannot_check", outcome.detail || "This capability cannot be checked safely.", before, now(), Date.now() - started);
        result.consecutiveFailures = 0;
        results.push(result);
        if (entry.group === "Free live reads") freeReadCache.set(entry.id,{at:Date.now(),result});
        continue;
      }
      const ok = outcome?.ok === true;
      const failures = ok ? 0 : (Number(before.consecutiveFailures) || 0) + 1;
      const connectionConfirmed = outcome?.connectedBefore !== false;
      const status = ok ? "working" : failures >= 2 && connectionConfirmed ? "broken" : "checking_again";
      const detail = status === "checking_again"
        ? (!connectionConfirmed ? "This account has not been confirmed connected before; Checker will not label it broken or send a broken alert." : ["expired", "missing_permission"].includes(outcome?.issue) ? outcome.detail : "One check did not pass. Checker will try it again before asking you to do anything.")
        : outcome?.detail || (ok ? "Read-only check passed." : "This check failed twice. Review the recommended action.");
      const result = resultShape(entry, status, detail, { ...before, consecutiveFailures: failures }, now(), Date.now() - started);
      result.consecutiveFailures = failures;
      result.connectedBefore = ok || outcome?.connectedBefore === true || Boolean(before.connectedBefore || before.lastSuccessfulAt);
      results.push(result);
      if (entry.group === "Free live reads") freeReadCache.set(entry.id,{at:Date.now(),result});
      if (status === "broken" && before.status !== "broken") await onTransition({ type: "broken", result });
      if (ok && before.status === "broken") await onTransition({ type: "recovered", result });
    }
    let persistFailed = false;
    try { await persist(results); } catch { persistFailed = true; }
    return { skipped: false, checkedAt: now().toISOString(), results, persistFailed };
  })();
  try { return await active; } finally { active = null; }
}
module.exports = { runChecker, safeText, bounded, isVerifiedAccountTransition };

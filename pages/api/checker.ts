import type { NextApiRequest, NextApiResponse } from "next";
import { createClient } from "@supabase/supabase-js";
const { requireSession } = require("../../lib/requireSession");
const { getConnectionHealth, UNUSED_MARKETPLACES, isConnectionCheckStale } = require("../../lib/connectionKeeper");
const { checkSocialAccount, savedSettingsToken } = require("../../lib/socialAccountHealth");
const { resolveOwnerUserId } = require("../../lib/checker/owner");
const { refresh } = require("../../lib/buddy/autoReconnect");
const { runChecker, isVerifiedAccountTransition } = require("../../lib/checker/run");
const { REGISTRY } = require("../../lib/checker/registry");
const { createFreeReadProbes } = require("../../lib/checker/freeReads");
const { lockedDoorProbe } = require("../../lib/checker/lockedDoorProbe");
const { loadResults, saveResults, isCheckerStale } = require("../../lib/checker/storage");
const { sendCheckerAlert, sendWarningAlerts, markCheckerAlertOk } = require("../../lib/checker/alerts");
const { isPostingCheckerTransition } = require("../../lib/connectionKeeperAlerts");
const { readWarnings } = require("../../lib/buddy/postOrderWatch");
const { EbayConnector } = require("../../lib/channels/apiConnectors");
import { buildMorningSteps } from "./cron/morning-run";
const { noWriteDb, runHealthPass } = require("../../lib/buddy/healthPass");
export const config = { maxDuration: 300 };

const { enforceTenantRateLimit } = require("../../lib/rateLimit");
const LIVE_CHECKER_CHANNELS = new Set(["ebay", "etsy", "amazon", "tiktok-shop", "whatnot"]);
const scrubConnection = (check: any) => {
  const status = check?.status;
  if (check?.retryable) return {ok:false,detail:"The service was busy or unreachable."};
  if (check?.notConnected || status === "not_connected") return { notConnected:true };
  if (status === "ok" || status === "connected") return { ok:true, detail:"Live read-only account check passed." };
  return { ok:false, detail:check?.detail || "Live account check did not pass." };
};
function checkerBaseUrl(){return process.env.CHECKER_BASE_URL||process.env.APP_URL||process.env.NEXT_PUBLIC_APP_URL||process.env.MORNING_RUN_BASE_URL||(process.env.VERCEL_URL?`https://${process.env.VERCEL_URL}`:"");}
async function performChecker(tenantId: string, userId: string, manual: boolean, baseUrl: string) {
  const runStartedAt = new Date().toISOString();
  const db = process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY
    ? createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth:{ persistSession:false } })
    : null;
  const ownerResolution = userId ? { ok: true, userId, reason: null } : await resolveOwnerUserId(db, tenantId);
  const socialUserId = ownerResolution.userId;
  const loaded = await loadResults(db,tenantId);
  const previous = loaded.results || {};
  const connectionIds = ["ebay","etsy","amazon","tiktok-shop"];
  const connectionDue = manual || connectionIds.some(id => { const at=Date.parse(previous[`channel:${id}`]?.checkedAt||""); return !Number.isFinite(at) || Date.now()-at>=60*60*1000; }) || Object.keys(previous).some(id=>id.startsWith("social:")&&(!Number.isFinite(Date.parse(previous[id]?.checkedAt||""))||Date.now()-Date.parse(previous[id].checkedAt)>=60*60*1000));
  if (connectionDue && connectionIds.some(id => (previous[`channel:${id}`]?.consecutiveFailures || 0) >= 1)) {
    try { await refresh(noWriteDb(db), tenantId, { userId, platforms: connectionIds, sleep: async () => {}, env: process.env }); } catch { /* live read remains authoritative */ }
  }
  let health: any = { checks:[] };
  if (connectionDue) { try { health = await getConnectionHealth(tenantId, process.env, null, {persist:false,includeSocial:false}); } catch { health = { checks:[] }; } }
  const byConnection = new Map<string, any>((health.checks || []).map((x: any) => [x.id,x]));
  const retryConnectionHealth = async () => {
    try { health = await getConnectionHealth(tenantId,process.env,null,{persist:false,includeSocial:false}); }
    catch { health = {checks:[]}; }
    byConnection.clear();
    for (const check of health.checks || []) byConnection.set(check.id,check);
  };
  const checkedSocial = new Map<string, any>();
  const timezone = process.env.MORNING_RUN_TIMEZONE || "America/New_York";
  const date = new Date().toISOString().slice(0,10);
  const dryDb = db ? noWriteDb(db) : null;
  const context: any = buildMorningSteps({ db:dryDb, tenantId, runDate:date, timezone, dryRun:true, deps:{} });
  const probes: Record<string, any> = createFreeReadProbes({env:process.env,baseUrl});
  for (const entry of REGISTRY) {
    if (entry.checkType === "locked_door") {
      probes[entry.id]=lockedDoorProbe(entry,{baseUrl});
      continue;
    }
    if (entry.channelId && entry.checkType === "live_read" && LIVE_CHECKER_CHANNELS.has(entry.channelId)) {
      probes[entry.id] = async ({retry}: any = {}) => {
        if (UNUSED_MARKETPLACES.has(entry.channelId)) return { notConnected: true };
        if (retry) await retryConnectionHealth();
        const raw = byConnection.get(entry.channelId) || (entry.channelId === "whatnot" ? byConnection.get("whatnot-account") : null);
        if (!raw || raw.notConnected || raw.notUsed || raw.status === "not_connected" || raw.status === "not_used") return { notConnected:true };
        const before = previous[entry.id] || {};
        const connectedBefore = Boolean(before.connectedBefore || before.lastSuccessfulAt || raw.scheduledStatus === "ok");
        if (raw.status === "missing_key" && !connectedBefore) return { notConnected:true };
        const outcome = scrubConnection(raw);
        return { ...outcome, connectedBefore: outcome.ok === true || connectedBefore };
      };
    } else if (entry.id === "connection:owner") {
      probes[entry.id] = async () => {
        const rows=(health.checks||[]).filter((x:any)=>!UNUSED_MARKETPLACES.has(x.id)&&(["ebay","whatnot-account"].includes(x.id)||String(x.id).startsWith("social-")));
        const socialChecks = Array.from(checkedSocial.values());
        const deadSocial = socialChecks.filter((check:any) => ["expired", "missing_permission", "expiring_soon"].includes(check.status));
        if (deadSocial.length) {
          return { ok: false, detail: `Social login needs attention: ${deadSocial.map((c:any) => c.platform).join(", ")}.`, connectedBefore: true };
        }
        const staleRows = rows.filter((row:any) => row.scheduledCheckedAt && isConnectionCheckStale(row.scheduledCheckedAt));
        if (staleRows.length) {
          return { ok: false, detail: `Scheduled connection checks are stale for ${staleRows.map((r:any) => r.label || r.id).join(", ")}.`, connectedBefore: true };
        }
        const historicalConnection = ["ebay"].some((id) => previous[`channel:${id}`]?.lastSuccessfulAt || previous[`channel:${id}`]?.connectedBefore || byConnection.get(id)?.scheduledStatus === "ok") || rows.some((row:any) => row.id.startsWith("social-") && byConnection.has(row.id)) || socialChecks.some((check:any) => check.keySaved) || Object.keys(previous).some((id) => id.startsWith("social:") && (previous[id]?.lastSuccessfulAt || previous[id]?.connectedBefore));
        if (!historicalConnection && (!rows.length || rows.every((row:any) => row.notConnected || row.status === "missing_key"))) return {notConnected:true};
        return rows.some((x:any)=>x.status === "ok") || socialChecks.some((check:any) => check.status === "working") ? {ok:true,detail:"At least one real account probe passed.",connectedBefore:true} : {ok:false,detail:historicalConnection ? "A previously connected marketplace or social account did not pass its live read-only check." : "No account has a prior confirmed connection; Checker will not label this broken.",connectedBefore:historicalConnection};
      };
    } else if (entry.id.startsWith("social:")) {
      probes[entry.id] = async () => {
        if (!socialUserId && !savedSettingsToken(entry.platform, process.env) && entry.platform !== "pinterest") {
          return { cannotCheck: true, detail: ownerResolution.reason || "Checker could not resolve the owner account." };
        }
        const check = await checkSocialAccount(entry.platform, { env:process.env, tenantId, userId:socialUserId, allowSharedSettings:true, live:true });
        checkedSocial.set(entry.platform, check);
        if (check.status === "working") return { ok:true, detail:check.detail, connectedBefore:true };
        if (check.status === "not_connected") return { notConnected:true };
        // Dead or expiring logins must show red (never cannot_check).
        if (check.status === "expired" || check.status === "missing_permission" || check.status === "expiring_soon") {
          return { ok:false, issue:check.status === "expiring_soon" ? "expired" : check.status, detail:check.detail, connectedBefore:true };
        }
        if (check.status === "network_problem") return { cannotCheck:true, detail:check.detail };
        return { cannotCheck:true, detail:check.detail };
      };
    } else if (entry.id === "checker:storage") {
      probes[entry.id] = async () => loaded.available ? {ok:true,detail:loaded.source === "local" ? "Checker history is saved locally until the results table is available." : "Checker history storage is available."} : {cannotCheck:true,detail:loaded.reason};
    } else if (entry.id.startsWith("page:")) {
      probes[entry.id] = async () => {
        const configuredBase = process.env.CHECKER_BASE_URL || process.env.APP_URL || process.env.NEXT_PUBLIC_APP_URL || process.env.MORNING_RUN_BASE_URL || (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : "");
        const base = configuredBase;
        if (!base) return {cannotCheck:true,detail:"Set CHECKER_BASE_URL or APP_URL to allow a safe HTTP page-load probe; static route presence alone is not proof."};
        try { const response = await fetch(new URL(entry.path,base),{method:"HEAD",signal:AbortSignal.timeout(8000)}); return response.ok ? {ok:true,detail:`Page responded with HTTP ${response.status}.`} : {ok:false,detail:`Page returned HTTP ${response.status}.`}; }
        catch { return {ok:false,detail:"Page did not respond to the safe load check."}; }
      };
    } else if (entry.id.startsWith("morning:")) {
      probes[entry.id] = async () => {
        if (entry.checkType === "cannot_check") return {cannotCheck:true,detail:entry.reason};
        const step = context.steps?.[entry.step];
        if (typeof step !== "function") return {cannotCheck:true,detail:"The existing Morning Run did not provide a dry-run implementation for this step."};
        const report = await runHealthPass({ steps:{ [entry.step]:step }, order:[entry.step], label:"Checker read-only dry run", timeoutMs:20000 });
        const row = report.steps[0];
        return row?.outcome === "ok" ? {ok:true,detail:"Existing read-only dry run completed successfully."} : row?.outcome === "skipped" ? {cannotCheck:true,detail:"The existing dry run safely skipped this step because its required inputs or work were unavailable."} : {ok:false,detail:"The existing read-only dry run failed or timed out; a temporary service issue is possible."};
      };
    }
  }
  let persistStatus: any = null;
  const outcome = await runChecker({ probes, previous, timeoutMs:25_000, force:manual, persist: async (results: any[]) => { persistStatus=await saveResults(db,tenantId,results,{lastRunAt:runStartedAt}); if(!persistStatus.available)throw new Error("Checker history is unavailable."); }, onTransition: async ({type,result}:any) => {
    const accountId = result.id.startsWith("channel:") || result.id.startsWith("social:");
    if (accountId && !isVerifiedAccountTransition(result)) return;
    const marketplaceIssue = (health.checks || []).some((row:any) => ["ebay", "whatnot-account"].includes(row.id) && (["broken", "expired", "missing_scope", "stale"].includes(row.status) || (row.scheduledCheckedAt && isConnectionCheckStale(row.scheduledCheckedAt))));
    // Step 2 owns posting-login phone alerts. Keep the Checker status and
    // snapshot, but don't send a second generic message for the same site.
    if (!isPostingCheckerTransition(result, marketplaceIssue, type === "recovered" ? previous[result.id] : null)) {
      try { await sendCheckerAlert({ type, result, ...(type === "recovered" && result.id === "connection:owner" ? { requirePreviousStatus: "broken" } : {}) }); } catch (error:any) { console.error("[checker] alert delivery failed:", error.message); }
    }
    const id = result.id.startsWith("channel:") ? result.id.slice("channel:".length) : result.id.startsWith("social:") ? `social-${result.id.slice("social:".length)}` : null;
    if (!id || !db || !isVerifiedAccountTransition(result)) return;
    try { await db.from("connection_keeper_status").upsert({ id, label:result.name, status:type === "broken" ? "broken" : "ok", detail:type === "broken" ? "Checker saw two consecutive failures for a previously confirmed account." : "Live account check recovered.", checked_at:result.checkedAt },{onConflict:"id"}); } catch { /* Existing Keeper status is best effort. */ }
  }});
  const saved = outcome.skipped ? loaded : await loadResults(db,tenantId);
  const storageAvailable = saved.available && !outcome.persistFailed && (persistStatus?.available !== false);
  let results = storageAvailable && saved.results ? Object.values(saved.results).sort((a:any,b:any) => Number(b.status === "broken") - Number(a.status === "broken") || a.name.localeCompare(b.name)) : outcome.results;
  if(!storageAvailable)results=results.map((row:any)=>row.id==="checker:storage"?{...row,status:"cannot_check",detail:"Checker results could not be saved and read back."}:row);
  const storage = storageAvailable ? (saved.source === "local" ? saved.reason : "available") : saved.reason || persistStatus?.reason || "Checker results could not be saved.";
  const previousRunAt = loaded.lastRunAt || null;
  const stoppedWarning = isCheckerStale(previousRunAt);
  // Hourly eBay deadline and no-scan warnings (read-only). Each stage emails
  // the owner once via the existing alert sender; a failed eBay read leads
  // with an honest "could not be read" warning instead of an all-clear.
  let warnings: any[] = [];
  try {
    const ebay = new EbayConnector();
    const token = await ebay._getAccessToken(tenantId);
    const found = await readWarnings({
      token,
      refreshToken: () => ebay._getAccessToken(tenantId, false, true),
      request: fetch,
      env: process.env,
      db,
      tenantId,
      now: Date.now(),
    });
    warnings = found.warnings || [];
    try {
      await sendWarningAlerts(found.alerts, { env: process.env });
    } catch (error: any) {
      console.error("[checker] warning alert failed:", error?.message || error);
    }
    if (!warnings.some((row: any) => row.key === "read:ebay")) markCheckerAlertOk("read:ebay", { env: process.env });
  } catch (error: any) {
    console.error("[checker] warning read failed:", error?.message || error);
    warnings = [{
      key: "read:ebay",
      kind: "read",
      stage: "open",
      label: "eBay could not be read",
      text: `eBay could not be read right now (${String(error?.message || error).slice(0, 120)}), so the deadline and no-scan warnings cannot be checked. Open Seller Hub yourself and answer anything close to its deadline — do not assume nothing is due.`,
      url: "https://www.ebay.com/sh/cases",
      deadline: null,
    }];
    try {
      await sendWarningAlerts(warnings, { env: process.env });
    } catch (alertError: any) {
      console.error("[checker] warning alert failed:", alertError?.message || alertError);
    }
  }
  return { ...outcome, warnings, storage, results, lastRunAt: saved.lastRunAt || persistStatus?.lastRunAt || outcome.checkedAt || previousRunAt, stoppedWarning, warning: stoppedWarning ? (!previousRunAt ? "Checker has not completed a run yet." : "Checker had not run for three hours before this check. Verify the hourly schedule.") : null };
}
let checkerExecution: Promise<any> | null = null;
export function executeChecker(tenantId: string, userId: string, manual: boolean, baseUrl = checkerBaseUrl()) {
  if (checkerExecution) return checkerExecution;
  checkerExecution = performChecker(tenantId,userId,manual,baseUrl).finally(() => { checkerExecution = null; });
  return checkerExecution;
}
export default async function handler(req: NextApiRequest,res: NextApiResponse) {
  if (req.method !== "GET" && req.method !== "POST") { res.setHeader("Allow","GET, POST"); return res.status(405).json({ok:false,error:"Method not allowed"}); }
  const session = await requireSession(req,res); if (!session) return;
  if (String(session.tenantId).toLowerCase() !== String(process.env.PLATFORM_OWNER_TENANT_ID || "").toLowerCase()) return res.status(403).json({ok:false,error:"Owner access only"});
  if (req.method === "POST" && !enforceTenantRateLimit(session,res,"checker-now",{max:1,windowMs:60_000})) return;
  try { const report = await executeChecker(session.tenantId,session.userId,req.method === "POST"); return res.status(200).json({ok:true,...report}); }
  catch (error: any) { console.error("[checker] run failed:", error?.message || error); return res.status(503).json({ok:false,error:"Checker could not complete. Check the storage setup and try again."}); }
}

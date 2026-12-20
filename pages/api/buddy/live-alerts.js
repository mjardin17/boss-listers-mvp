const fs = require("fs");
const path = require("path");
const { requireSession } = require("../../../lib/requireSession");
const { readAllStorefronts } = require("../../../lib/storefrontsAll");
const { listItems } = require("../../../lib/intake/store");
const { getConnectionHealth } = require("../../../lib/connectionKeeper");
const { readLastSyncReport, formatSyncReportLine } = require("../../../lib/buddy/syncProof");
const { createClient } = require("@supabase/supabase-js");

export default async function handler(req, res) {
  if (req.method !== "GET") { res.setHeader("Allow", "GET"); return res.status(405).json({ ok: false, error: "Method not allowed" }); }
  const session = await requireSession(req, res); if (!session) return;
  const alerts = [];
  const logPath = path.join(process.cwd(), "logs", "inventory-sync.log");
  try {
    const lines = fs.readFileSync(logPath, "utf8").split(/\r?\n/).filter(Boolean).slice(-500);
    for (const [i, line] of lines.entries()) if (/sold|stock|inventory|fail|error|warning/i.test(line)) alerts.push({ id: `log-${i}-${line.slice(0,48)}`, type: /fail|error/i.test(line) ? "failure" : /sold/i.test(line) ? "sold" : "stock", text: line.slice(0, 500), at: null });
  } catch { /* Missing log is a valid empty feed, never fabricate activity. */ }
  try {
    const items = listItems(session.tenantId);
    for (const item of items) {
      if (item.status === "needs_ok") alerts.push({ id: `approval-${item.id}`, type: "approval", text: `Needs your OK: ${item.draft?.title || "Untitled item"}`, at: item.updatedAt || item.createdAt || null });
      if (new Date(item.createdAt).getTime() > Date.now() - 60 * 60 * 1000) alerts.push({ id: `lounge-${item.id}`, type: "lounge", text: `New Lounge item: ${item.draft?.title || "Untitled item"}`, at: item.createdAt });
    }
  } catch { alerts.push({ id: "lounge-read-error", type: "failure", text: "Lounge alerts could not be loaded.", at: null }); }
  let whatNeedsMe = [];
  try {
    const health = await getConnectionHealth(session.tenantId, process.env, session.userId);
    whatNeedsMe = health.cards || [];
    for (const alert of health.alerts) {
      alerts.push({
        id: `connection-${alert.id}-${alert.status}`,
        type: "connection",
        status: alert.status,
        text: alert.text,
        reconnectUrl: alert.reconnectUrl,
        at: new Date().toISOString(),
      });
    }
  } catch {
    // Connection health is an additive Buddy Live signal; preserve other alerts.
  }
  try {
    const stores = await readAllStorefronts();
    for (const order of stores.ebay?.sold?.orders || []) alerts.push({ id: `sold-${order.orderId}`, type: "sold", orderId: String(order.orderId), text: `Sold: ${(order.items || []).join(", ") || order.orderId}`, at: order.createdAt || order.soldAt || null });
  } catch { alerts.push({ id: "inventory-read-error", type: "failure", text: "Storefront activity could not be checked.", at: null }); }
  let morningRun = null, listingDrafts = [];
  try {
    if (process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY) {
      const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
      const { data } = await db.from("morning_run_reports").select("run_date,status,report,created_at").eq("tenant_id", session.tenantId).order("run_date", { ascending: false }).limit(1).maybeSingle();
      morningRun = data || null;
      if (session.tenantId === process.env.PLATFORM_OWNER_TENANT_ID) {
        const drafts = await db.from("morning_listing_posts").select("product_id,marketplace,run_date,draft").eq("tenant_id",session.tenantId).eq("state","draft").order("created_at",{ascending:false});
        listingDrafts = drafts.data || [];
      }
    }
  } catch { /* Morning Run summary is additive; retain the rest of Buddy Live. */ }
  const lastSyncSummary = readLastSyncReport();
  const syncReport = {
    line: formatSyncReportLine(lastSyncSummary),
    summary: lastSyncSummary,
  };
  return res.status(200).json({ ok: true, alerts: alerts.slice(-200), whatNeedsMe, morningRun, listingDrafts, syncReport });
}

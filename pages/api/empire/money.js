// GET /empire/money?days=30: read-only cached money report for Empire OS.
const { loadEnvConfig } = require("@next/env");
const { createClient } = require("@supabase/supabase-js");
const { requireEmpireKey } = require("../../../lib/requireEmpireKey");
const { ownerTenantId } = require("../../../lib/empireContract");
const { loadTrueProfit } = require("../../../lib/trueProfit");
const { buildMoneyReport, parseReportDays } = require("../../../lib/empireMoneyCards");

export default async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  if (!requireEmpireKey(req, res)) return;
  const days = parseReportDays(req.query?.days);
  if (days == null) return res.status(400).json({ ok: false, error: "days must be a whole number from 1 to 90" });
  loadEnvConfig(process.cwd());
  const tenantId = ownerTenantId();
  if (!tenantId) return res.status(503).json({ ok: false, error: "PLATFORM_OWNER_TENANT_ID is not set" });
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return res.status(503).json({ ok: false, error: "Boss Listers money data is not configured" });
  }
  try {
    const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
    const profit = await loadTrueProfit(db, tenantId, { now: Date.now(), days });
    res.setHeader("Cache-Control", "no-store");
    return res.status(200).json(buildMoneyReport({ profit, days, now: new Date(), timezone: process.env.MORNING_RUN_TIMEZONE || "America/New_York" }));
  } catch (error) {
    console.error("[empire/money]", error?.message || "source read failed");
    return res.status(502).json({ ok: false, error: "Money data could not be read right now" });
  }
}

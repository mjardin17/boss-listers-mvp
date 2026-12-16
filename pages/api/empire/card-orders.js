// GET /empire/card-orders?days=30: card orders from the app's saved orders and catalog categories.
const { loadEnvConfig } = require("@next/env");
const { createClient } = require("@supabase/supabase-js");
const { requireEmpireKey } = require("../../../lib/requireEmpireKey");
const { ownerTenantId } = require("../../../lib/empireContract");
const { loadTrueProfit } = require("../../../lib/trueProfit");
const { buildCardOrdersReport, parseReportDays } = require("../../../lib/empireMoneyCards");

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
    return res.status(503).json({ ok: false, error: "Boss Listers order data is not configured" });
  }
  try {
    const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
    const profit = await loadTrueProfit(db, tenantId, { now: Date.now(), days, includeOrders: true });
    res.setHeader("Cache-Control", "no-store");
    const sourceStatus = { ...profit.sourceStatus, dataReadAt: profit.dataReadAt };
    return res.status(200).json(buildCardOrdersReport({
      orders: profit.orders || [], days, now: new Date(), timezone: process.env.MORNING_RUN_TIMEZONE || "America/New_York", sourceStatus,
    }));
  } catch (error) {
    console.error("[empire/card-orders]", error?.message || "source read failed");
    return res.status(502).json({ ok: false, error: "Card orders could not be read right now" });
  }
}

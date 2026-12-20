// pages/api/costs/profit.js
// True profit on the costs screen. Signed-in owner only, tenant-scoped.
//   GET  -> { ok, financeStatus, financeDetail, weeks, sales, unsure }
//           weeks: last 8 Monday-to-Sunday weeks (true profit, fees, label costs, buyer-paid shipping)
//           sales: newest 40 sales, each with its profit breakdown
//           unsure: sold items that may match more than one eBay order, waiting for a yes or no
//   POST { action: "confirm" | "reject", id }  -> record Josh's decision on one unsure match
// Reads only cached data; never calls eBay. Nothing is listed, sent or bought.
const { createClient } = require("@supabase/supabase-js");
const { requireSession } = require("../../../lib/requireSession");
const { loadTrueProfit, feedProfit, groupByWeek } = require("../../../lib/trueProfit");
const { readUnsureMatches, decideSaleMatch } = require("../../../lib/ebayFinances");

const SUPABASE_URL = process.env.SUPABASE_URL;
const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const bad = (res, error, status = 400) => res.status(status).json({ ok: false, error });

export default async function handler(req, res) {
  if (req.method !== "GET" && req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return bad(res, "Method not allowed", 405);
  }
  const session = await requireSession(req, res);
  if (!session) return;
  if (!SUPABASE_URL || !SERVICE_ROLE_KEY) return bad(res, "Supabase is not configured on this server.", 503);
  const db = createClient(SUPABASE_URL, SERVICE_ROLE_KEY);
  try {
    if (req.method === "POST") {
      const { action, id } = req.body || {};
      if (!id) return bad(res, "Missing id.");
      const result = await decideSaleMatch(db, session.tenantId, String(id), action);
      return res.status(200).json({ ok: true, ...result });
    }
    const [truth, unsure] = await Promise.all([
      loadTrueProfit(db, session.tenantId, { now: Date.now() }),
      readUnsureMatches(db, session.tenantId).catch(() => []),
    ]);
    const timezone = process.env.MORNING_RUN_TIMEZONE || "America/New_York";
    return res.status(200).json({
      ok: true,
      financeStatus: truth.financeStatus,
      financeDetail: truth.financeDetail,
      weeks: groupByWeek(truth.rows, timezone).slice(0, 8),
      sales: truth.rows.slice(0, 40).map((r) => ({ key: r.key, orderId: r.orderId, site: r.site, soldAt: r.soldAt, title: r.title, units: r.units, ...feedProfit(r) })),
      unsure: unsure.map((u) => ({ id: u.id, sku: u.sku, orderId: u.marketplace_order_id, reasons: u.reasons || [], score: u.score })),
    });
  } catch (err) {
    console.error("[api/costs/profit]", err.message);
    return bad(res, "True profit could not be read right now.", err.statusCode && err.statusCode < 500 ? err.statusCode : 500);
  }
}

const { requireSession } = require("../../../lib/requireSession");
const { tenantId, db } = require("../../../lib/storeReturn/shared");
const { settingsFor } = require("../../../lib/storeReturn/codes");
const { cameBackRates } = require("../../../lib/storeReturn/attribution");

const SETTINGS = new Set(["next_purchase_discount_pct","repeat_discount_step_pct","max_discount_pct","code_valid_days","loyalty_points_per_currency","loyalty_reward_threshold","loyalty_reward_amount","referral_give_amount","referral_get_amount","free_gift_enabled","free_gift_sku","free_gift_min_orders","email_daily_limit","drop_minimum_match_score"]);
export default async function handler(req, res) {
  if (!["GET","PATCH"].includes(req.method)) { res.setHeader("Allow", "GET, PATCH"); return res.status(405).json({ ok: false, error: "Method not allowed" }); }
  const session = await requireSession(req, res); if (!session) return;
  if (session.role !== "owner") return res.status(403).json({ ok: false, error: "Workspace owner required." });
  const tenant = session.tenantId || tenantId();
  try {
    if (req.method === "PATCH") {
      const patch = {};
      for (const [key, value] of Object.entries(req.body || {})) {
        if (!SETTINGS.has(key)) continue;
        if (key === "free_gift_enabled") { if (typeof value !== "boolean") return res.status(400).json({ ok: false, error: `${key} must be a boolean.` }); patch[key] = value; }
        else if (key === "free_gift_sku") patch[key] = String(value || "").trim().slice(0, 120) || null;
        else if (typeof value === "number" && Number.isFinite(value)) patch[key] = value;
        else return res.status(400).json({ ok: false, error: `${key} must be numeric.` });
      }
      if (!Object.keys(patch).length) return res.status(400).json({ ok: false, error: "No supported settings were provided." });
      patch.updated_at = new Date().toISOString();
      const updated = await db("PATCH", `/store_return_settings?tenant_id=eq.${encodeURIComponent(tenant)}`, patch, { Prefer: "return=representation" });
      return res.status(200).json({ ok: true, settings: Array.isArray(updated) ? updated[0] : updated });
    }
    const [settings, orders, drops, signups, codes, loyalty, inbox, recentOrders, siteCoupons] = await Promise.all([
      settingsFor(tenant),
      db("GET", `/store_return_orders?tenant_id=eq.${encodeURIComponent(tenant)}&select=source_site,buyer_hash,paid_at,status&order=paid_at.desc&limit=20000`),
      db("GET", `/store_return_drops?tenant_id=eq.${encodeURIComponent(tenant)}&select=id,drop_date,subject,item_skus,state,created_at,approved_at,sent_at&order=drop_date.desc&limit=7`),
      db("GET", `/store_return_signups?tenant_id=eq.${encodeURIComponent(tenant)}&select=state,source_site&limit=10000`),
      db("GET", `/store_return_codes?tenant_id=eq.${encodeURIComponent(tenant)}&select=id,purpose,source_site,use_count,expires_at&limit=10000`),
      db("GET", `/store_return_loyalty?tenant_id=eq.${encodeURIComponent(tenant)}&select=points,paid_orders&limit=10000`),
      db("GET", `/store_return_inbox?tenant_id=eq.${encodeURIComponent(tenant)}&state=eq.open&select=id,kind,title,created_at&order=created_at.desc&limit=25`),
      db("GET", `/store_return_orders?tenant_id=eq.${encodeURIComponent(tenant)}&select=id,source_site,item_title,item_sku,paid_at&order=paid_at.desc&limit=20`),
      db("GET", `/store_return_codes?tenant_id=eq.${encodeURIComponent(tenant)}&purpose=eq.same_site_repeat&site_coupon_state=eq.pending&select=id,source_site,code_last4,discount_value,source_order_id,created_at&order=created_at.asc&limit=200`),
    ]);
    const sourceSignups = {};
    for (const row of signups || []) if (row.source_site) sourceSignups[row.source_site] = (sourceSignups[row.source_site] || 0) + 1;
    return res.status(200).json({ ok: true, settings, cameBackToStore: cameBackRates(orders), signups: { confirmed: (signups || []).filter((r) => r.state === "confirmed").length, bySite: sourceSignups }, codes: { issued: (codes || []).length, redeemed: (codes || []).filter((r) => Number(r.use_count) > 0).length }, loyalty: { members: (loyalty || []).length, pointsOutstanding: (loyalty || []).reduce((n,r) => n + Number(r.points || 0),0) }, drops: drops || [], inbox: inbox || [], recentOrders: recentOrders || [], siteCoupons: siteCoupons || [] });
  } catch (error) {
    console.error("[store-return/owner]", error.message);
    return res.status(500).json({ ok: false, error: "Could not load Store Return settings." });
  }
}

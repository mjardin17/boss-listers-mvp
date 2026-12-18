// Private Shelfline JSON feed. Never return raw email addresses or coupon values.
const { authorizeShelfline } = require("../../../lib/storeReturn/apiKey");
const { tenantId, db, isCharizard } = require("../../../lib/storeReturn/shared");
const inventory = require("../../../lib/supabaseInventory");

function safeHttps(value) { try { const url = new URL(String(value)); return url.protocol === "https:" ? url.toString() : null; } catch { return null; } }
function safePlace(place) {
  if (!place || typeof place !== "object") return null;
  const name = String(place.name || place.title || place.platform || "").slice(0, 160);
  const url = safeHttps(place.url || place.link);
  if (!name && !url) return null;
  return { name, url, platform: String(place.platform || "").slice(0, 80), score: Number.isFinite(Number(place.score)) ? Number(place.score) : null };
}

export default async function handler(req, res) {
  if (req.method !== "GET") { res.setHeader("Allow", "GET"); return res.status(405).json({ ok: false, error: "Method not allowed" }); }
  if (!authorizeShelfline(req)) return res.status(401).json({ ok: false, error: "Unauthorized" });
  try {
    const tenant = tenantId();
    const [followers, handoffs, inbox, codes, redemptions, signups, loyalty] = await Promise.all([
      inventory.listItemFollowers(tenant, { limit: 500 }),
      db("GET", `/store_return_audience_handoffs?tenant_id=eq.${encodeURIComponent(tenant)}&select=id,item_sku,handoff_type,state,remote_id,result_data,created_at&order=created_at.desc&limit=500`),
      db("GET", `/store_return_inbox?tenant_id=eq.${encodeURIComponent(tenant)}&select=id,kind,title,related_id,state,created_at&order=created_at.desc&limit=500`),
      db("GET", `/store_return_codes?tenant_id=eq.${encodeURIComponent(tenant)}&select=id,code_last4,buyer_hash,source_site,purpose,discount_type,discount_value,use_count,expires_at,created_at&order=created_at.desc&limit=1000`),
      db("GET", `/store_return_redemptions?tenant_id=eq.${encodeURIComponent(tenant)}&select=code_id,state,reserved_at&limit=5000`),
      db("GET", `/store_return_signups?tenant_id=eq.${encodeURIComponent(tenant)}&select=id,email_hash,state,source_site,source_card,source_code,source_social,favorite_categories,created_at,confirmed_at&order=created_at.desc&limit=2000`),
      db("GET", `/store_return_loyalty?tenant_id=eq.${encodeURIComponent(tenant)}&select=buyer_hash,points,lifetime_points,paid_orders,favorite_categories,last_order_at,updated_at&order=updated_at.desc&limit=2000`),
    ]);
    const socialPosts = (followers || []).filter((item) => !isCharizard({ sku: item.sku, title: item.title || item.products?.title })).flatMap((item) => (item.steps || []).filter((step) => step.key?.startsWith("social:") && step.status !== "not_connected").map((step) => ({ item_sku: item.sku, item_title: item.title || item.products?.title || null, platform: step.key.slice(7), state: step.status, url: safeHttps(step.url), remote_id: step.remoteId || null, updated_at: step.updatedAt || null })));
    const audiencePlaces = (handoffs || []).flatMap((row) => (row.result_data?.places || []).map(safePlace).filter(Boolean).map((place) => ({ item_sku: row.item_sku, handoff_state: row.state, handoff_type: row.handoff_type, ...place })));
    const now = Date.now();
    const codeState = new Map((redemptions || []).map((row) => [row.code_id, row.state === "reserved" && Date.now() - Date.parse(row.reserved_at) > 86400000 ? "available" : row.state]));
    return res.status(200).json({
      ok: true,
      generatedAt: new Date(now).toISOString(),
      social_posts: socialPosts,
      audience_places: audiencePlaces,
      inbox_items: inbox || [],
      codes: (codes || []).map((row) => ({ id: row.id, code_suffix: row.code_last4, buyer_ref: String(row.buyer_hash).slice(0, 12), source_site: row.source_site, purpose: row.purpose, discount_type: row.discount_type, discount_value: Number(row.discount_value), uses: Number(row.use_count), status: Number(row.use_count) ? "redeemed" : Date.parse(row.expires_at) <= now ? "expired" : codeState.get(row.id) || "available", expires_at: row.expires_at, created_at: row.created_at })),
      signups: (signups || []).map((row) => ({ id: row.id, subscriber_ref: String(row.email_hash).slice(0, 12), state: row.state, source_site: row.source_site, source_card: row.source_card, source_code: row.source_code ? String(row.source_code).slice(0, 12) : null, source_social: row.source_social, favorite_categories: row.favorite_categories || [], created_at: row.created_at, confirmed_at: row.confirmed_at })),
      loyalty: (loyalty || []).map((row) => ({ buyer_ref: String(row.buyer_hash).slice(0, 12), points: row.points, lifetime_points: row.lifetime_points, paid_orders: row.paid_orders, favorite_categories: row.favorite_categories || [], last_order_at: row.last_order_at, updated_at: row.updated_at })),
    });
  } catch (error) {
    console.error("[store-return/shelfline]", error.message);
    return res.status(500).json({ ok: false, error: "Shelfline feed is temporarily unavailable." });
  }
}

// GET /api/video-scoreboard — "What sold from video" scoreboard for the signed-in tenant.
// Combines real video drafts, real short-link click counts, and real paid orders.
// Never invents numbers or returns buyer PII.

const { createClient } = require("@supabase/supabase-js");
const { requireSession } = require("../../../lib/requireSession");
const { enforceTenantRateLimit } = require("../../../lib/rateLimit");
const { listDrafts } = require("../../../lib/videoDraft");
const { listVideoLinks } = require("../../../lib/videoTracking");
const { buildVideoScoreboard } = require("../../../lib/videoScoreboard");
const { analyzeVideoScoreboard } = require("../../../lib/videoLearnLoop");
const shelfline = require("../../../lib/shelflineClient");

// Real per-post stats from Shelfline (views, likes, comments, watch time).
// When Shelfline is not connected or returns nothing, stats stay empty and
// statsNote explains it — the numbers are never invented.
async function readShelflineStatsSafe() {
  try {
    await shelfline.loadStoredSettingsIntoEnv();
    if (!shelfline.isConfigured()) {
      return { stats: [], note: "No stats yet — Shelfline is not connected. Connect it in Video Drafts to bring in views, likes and comments." };
    }
    const result = await shelfline.getStats();
    if (!result.ok) {
      return { stats: [], note: result.reason || "No stats yet — Shelfline did not return any per-post numbers." };
    }
    if (!result.stats.length) {
      return { stats: [], note: "No stats yet — Shelfline has not counted any posts." };
    }
    return { stats: result.stats, note: null };
  } catch (err) {
    console.error("[video-scoreboard] shelfline stats error:", err.message);
    return { stats: [], note: "No stats yet — could not reach Shelfline right now." };
  }
}

async function readOrdersSafe(tenantId) {
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return { orders: [], note: "Order database is not configured yet, so sales counts are not available." };
  }
  try {
    const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
    const { data, error } = await db
      .from("orders")
      .select(
        "id,marketplace,marketplace_order_id,order_status,total_price,sold_at,created_at,utm_source,utm_medium,utm_campaign,ads_ref,raw_data,order_items(sku,title,quantity,unit_price,subtotal)"
      )
      .eq("tenant_id", tenantId)
      .order("sold_at", { ascending: false, nullsFirst: false })
      .order("created_at", { ascending: false })
      .limit(500);
    if (error) {
      console.error("[video-scoreboard] orders query failed:", error.message);
      return { orders: [], note: "Orders could not be loaded right now." };
    }
    return { orders: data || [], note: null };
  } catch (err) {
    console.error("[video-scoreboard] orders error:", err.message);
    return { orders: [], note: "Orders could not be loaded right now." };
  }
}

export default async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireSession(req, res);
  if (!session) return undefined;
  if (!enforceTenantRateLimit(session, res, "video-scoreboard", { max: 60 })) return undefined;

  res.setHeader("Cache-Control", "private, no-store, max-age=0");

  try {
    const [drafts, links, orderResult, shelfResult] = await Promise.all([
      listDrafts(session.tenantId, 200),
      listVideoLinks({ tenantId: session.tenantId }),
      readOrdersSafe(session.tenantId),
      readShelflineStatsSafe(),
    ]);

    const scoreboard = buildVideoScoreboard({
      drafts,
      orders: orderResult.orders,
      links,
      stats: shelfResult.stats,
    });
    const learnLoop = analyzeVideoScoreboard(scoreboard);

    return res.status(200).json({
      ok: true,
      scoreboard,
      learnLoop,
      ordersNote: orderResult.note,
      statsNote: shelfResult.note,
    });
  } catch (err) {
    console.error("[video-scoreboard]", err.message);
    return res.status(500).json({ ok: false, error: "Could not load video scoreboard." });
  }
}

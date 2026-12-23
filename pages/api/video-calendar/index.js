// GET /api/video-calendar — read this week's saved video calendar + learn loop days
// POST /api/video-calendar — "Build my week": create draft-only video slots from real stock
// Everything lands in the existing videoDraft queue for one-tap Approve. Never publishes.

const { createClient } = require("@supabase/supabase-js");
const { requireSession } = require("../../../lib/requireSession");
const { enforceTenantRateLimit } = require("../../../lib/rateLimit");
const { listStock } = require("../../../lib/supabaseInventory");
const { listChannels, getCategoryMapping } = require("../../../lib/channelVideos");
const { listDrafts } = require("../../../lib/videoDraft");
const { listVideoLinks } = require("../../../lib/videoTracking");
const { buildVideoScoreboard } = require("../../../lib/videoScoreboard");
const { analyzeVideoScoreboard } = require("../../../lib/videoLearnLoop");
const {
  getMondayWeekStart,
  buildWeeklyCalendarDrafts,
  getSavedWeeklyCalendar,
  stockCommercialDraftEntries,
} = require("../../../lib/weeklyVideoCalendar");

async function readStockSafe(tenantId) {
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return { products: [], note: "Stock database is not configured yet." };
  }
  try {
    const products = await listStock(tenantId);
    return { products: Array.isArray(products) ? products : [], note: null };
  } catch (err) {
    console.error("[video-calendar] stock load failed:", err.message);
    return { products: [], note: "Stock could not be loaded right now." };
  }
}

async function readOrdersSafe(tenantId) {
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return [];
  }
  try {
    const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
    const { data, error } = await db
      .from("orders")
      .select("id,order_status,total_price,sold_at,created_at,utm_source,utm_medium,utm_campaign,ads_ref,raw_data,order_items(sku,title,quantity,unit_price,subtotal)")
      .eq("tenant_id", tenantId)
      .order("sold_at", { ascending: false, nullsFirst: false })
      .order("created_at", { ascending: false })
      .limit(300);
    if (error) return [];
    return data || [];
  } catch {
    return [];
  }
}

export default async function handler(req, res) {
  if (req.method !== "GET" && req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireSession(req, res);
  if (!session) return undefined;
  if (!enforceTenantRateLimit(session, res, "video-calendar", { max: 30 })) return undefined;

  res.setHeader("Cache-Control", "private, no-store, max-age=0");
  const tenantId = session.tenantId;
  const weekStart = String(req.query?.weekStart || req.body?.weekStart || getMondayWeekStart()).slice(0, 10);

  try {
    const [channels, mapping, drafts, links, orders] = await Promise.all([
      listChannels(),
      getCategoryMapping(),
      listDrafts(tenantId, 200),
      listVideoLinks({ tenantId }),
      readOrdersSafe(tenantId),
    ]);

    const scoreboard = buildVideoScoreboard({ drafts, orders, links });
    const learnLoop = analyzeVideoScoreboard(scoreboard);

    if (req.method === "GET") {
      let calendar = await getSavedWeeklyCalendar(tenantId, weekStart);
      // Stock commercial drafts appear like other drafts. Slots Joshua set
      // (scheduledFor on the draft) join the week; unscheduled ones are
      // listed separately and never scheduled by this read.
      const stockCommercials = stockCommercialDraftEntries(drafts);
      if (calendar) {
        const existingDraftIds = new Set((calendar.slots || []).map((s) => s.draftId).filter(Boolean));
        const scheduledStock = stockCommercials.filter((s) => s.scheduledFor && !existingDraftIds.has(s.draftId));
        if (scheduledStock.length) calendar = { ...calendar, slots: [...(calendar.slots || []), ...scheduledStock] };
      }
      return res.status(200).json({
        ok: true,
        weekStart,
        calendar,
        stockCommercials,
        channels,
        learnLoop: {
          enoughData: learnLoop.enoughData,
          bestDaysOverall: learnLoop.bestDaysOverall,
          bestDaysByChannel: learnLoop.bestDaysByChannel,
          statusText: learnLoop.statusText,
        },
      });
    }

    const stockResult = await readStockSafe(tenantId);
    const result = await buildWeeklyCalendarDrafts({
      tenantId,
      ownerUserId: session.userId,
      products: stockResult.products,
      orders,
      channels,
      categoryMapping: mapping,
      learnLoop,
      weekStart,
    });

    return res.status(200).json({
      ok: true,
      weekStart,
      calendar: result.calendar,
      createdCount: result.createdDrafts.length,
      skippedExisting: result.skippedExisting,
      stockNote: stockResult.note,
      learnLoop: {
        enoughData: learnLoop.enoughData,
        bestDaysOverall: learnLoop.bestDaysOverall,
        bestDaysByChannel: learnLoop.bestDaysByChannel,
        statusText: learnLoop.statusText,
      },
    });
  } catch (err) {
    console.error("[video-calendar]", err.message);
    return res.status(500).json({ ok: false, error: "Could not build weekly video calendar." });
  }
}

// POST /api/cron/weekly-video-calendar — Monday draft-only auto-run.
// Guarded by x-cron-secret = WEEKLY_VIDEO_CALENDAR_CRON_SECRET (same pattern as signin-watcher).
// Never approves, uploads, or publishes — creates draft video slots only.

const { createClient } = require("@supabase/supabase-js");
const { isValidCronSecret } = require("../../../lib/stockSyncScheduler");
const { ownerTenantId } = require("../../../lib/empireContract");
const { listStock } = require("../../../lib/supabaseInventory");
const { listChannels, getCategoryMapping } = require("../../../lib/channelVideos");
const { listDrafts } = require("../../../lib/videoDraft");
const { listVideoLinks } = require("../../../lib/videoTracking");
const { buildVideoScoreboard, DEFAULT_TIMEZONE } = require("../../../lib/videoScoreboard");
const { analyzeVideoScoreboard } = require("../../../lib/videoLearnLoop");
const { buildWeeklyCalendarDrafts, getMondayWeekStart } = require("../../../lib/weeklyVideoCalendar");

function isMondayLocal(now = new Date(), timeZone = DEFAULT_TIMEZONE) {
  try {
    const weekday = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "long" }).format(now);
    return weekday === "Monday";
  } catch {
    return now.getUTCDay() === 1;
  }
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const expected = process.env.WEEKLY_VIDEO_CALENDAR_CRON_SECRET;
  if (!expected) {
    return res.status(503).json({ ok: false, error: "Weekly video calendar cron is not configured." });
  }
  if (!isValidCronSecret(req.headers["x-cron-secret"], expected)) {
    return res.status(401).json({ ok: false, error: "Unauthorized" });
  }

  const now = new Date();
  const force = req.query?.force === "1" || req.body?.force === true;
  if (!force && !isMondayLocal(now)) {
    return res.status(200).json({ ok: true, skipped: true, reason: "Runs on Mondays only (draft-only)." });
  }

  const tenantId = ownerTenantId();
  if (!tenantId) {
    return res.status(503).json({ ok: false, error: "PLATFORM_OWNER_TENANT_ID is not set." });
  }

  try {
    const [products, channels, mapping, drafts, links] = await Promise.all([
      listStock(tenantId).catch(() => []),
      listChannels(),
      getCategoryMapping(),
      listDrafts(tenantId, 200),
      listVideoLinks({ tenantId }),
    ]);

    let orders = [];
    if (process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY) {
      const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
      const { data } = await db
        .from("orders")
        .select("id,order_status,total_price,sold_at,created_at,utm_source,utm_medium,utm_campaign,ads_ref,raw_data,order_items(sku,title,quantity,unit_price,subtotal)")
        .eq("tenant_id", tenantId)
        .order("sold_at", { ascending: false, nullsFirst: false })
        .limit(300);
      orders = data || [];
    }

    const scoreboard = buildVideoScoreboard({ drafts, orders, links, now });
    const learnLoop = analyzeVideoScoreboard(scoreboard);
    const result = await buildWeeklyCalendarDrafts({
      tenantId,
      products,
      orders,
      channels,
      categoryMapping: mapping,
      learnLoop,
      now,
      weekStart: getMondayWeekStart(now),
    });

    return res.status(200).json({
      ok: true,
      draftOnly: true,
      weekStart: result.calendar.weekStart,
      createdCount: result.createdDrafts.length,
      skippedExisting: result.skippedExisting,
      totalSlots: result.calendar.slots.length,
    });
  } catch (err) {
    console.error("[weekly-video-calendar/cron]", err.message);
    return res.status(500).json({ ok: false, error: "weekly_video_calendar_failed" });
  }
}

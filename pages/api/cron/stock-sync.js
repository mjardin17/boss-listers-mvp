// POST /api/cron/stock-sync
// Called every 5 minutes by pg_cron (supabase/migrations/202612180001_stock_sync_schedule.sql).
// Runs the stock sync for every tenant whose automatic sync is on and whose
// site is due. There is no customer session here, so the caller must send the
// shared secret in the x-cron-secret header (env STOCK_SYNC_CRON_SECRET, the
// same value stored in Vault). Without a configured secret the route refuses.

const { runDueStockSyncs, isValidCronSecret } = require("../../../lib/stockSyncScheduler");

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  const expected = process.env.STOCK_SYNC_CRON_SECRET;
  if (!expected) {
    return res.status(503).json({ ok: false, error: "Scheduled sync is not configured on this server." });
  }
  if (!isValidCronSecret(req.headers["x-cron-secret"], expected)) {
    return res.status(401).json({ ok: false, error: "Unauthorized" });
  }

  try {
    const summary = await runDueStockSyncs({
      // Stock sync only needs to stop sold items; the post-check cron runs the
      // approved publishing steps. Keep heavy listing/video work off this tick.
      runFollowers: async (tenantId) => require("../../../lib/itemFollowerRunner").stopSoldItemFollowers({ tenantId }),
    });
    return res.status(200).json({ ok: true, ...summary });
  } catch (err) {
    console.error("[api/cron/stock-sync]", err.message);
    return res.status(500).json({ ok: false, error: "Scheduled sync failed. It will try again on the next tick." });
  }
}

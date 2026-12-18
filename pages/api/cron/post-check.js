// POST /api/cron/post-check
// Scheduled pass (supabase/migrations/202612190001_post_checks.sql). Checks every
// recorded post so items that drop later are caught. It NEVER posts: a repost
// always needs the owner's OK through /api/post-check/retry.
// Auth: x-cron-secret must match env POST_CHECK_CRON_SECRET (same value as the
// Vault secret post_check_cron_secret).

const { isValidCronSecret } = require("../../../lib/stockSyncScheduler");
const { runScheduledChecks } = require("../../../lib/postChecker/service");
const { buildDeps } = require("../../../lib/postChecker/wiring");
const { listTenantsWithPosts } = require("../../../lib/supabaseInventory");

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const expected = process.env.POST_CHECK_CRON_SECRET;
  if (!expected) {
    return res.status(503).json({ ok: false, error: "Scheduled post check is not configured on this server." });
  }
  if (!isValidCronSecret(req.headers["x-cron-secret"], expected)) {
    return res.status(401).json({ ok: false, error: "Unauthorized" });
  }
  try {
    const tenantIds = await listTenantsWithPosts();
    const summary = await runScheduledChecks({ tenantIds }, buildDeps());
    return res.status(200).json({ ok: true, ...summary });
  } catch (err) {
    console.error("[api/cron/post-check]", err.message);
    return res.status(500).json({ ok: false, error: "Scheduled post check failed. It will try again on the next tick." });
  }
}

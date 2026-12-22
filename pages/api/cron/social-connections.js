// POST /api/cron/social-connections — scheduled token refresh + live social checks.
// Read-only apart from OAuth token rotation and connection-health metadata; never posts.
const { isValidCronSecret } = require("../../../lib/stockSyncScheduler");
const { runScheduledSocialChecks } = require("../../../lib/socialConnectionMonitor");

export default async function handler(req, res) {
  if (req.method !== "POST") { res.setHeader("Allow", "POST"); return res.status(405).json({ ok: false, error: "Method not allowed" }); }
  const expected = process.env.SOCIAL_CONNECTION_CRON_SECRET;
  if (!expected) return res.status(503).json({ ok: false, error: "Scheduled social connection checks are not configured." });
  if (!isValidCronSecret(req.headers["x-cron-secret"], expected)) return res.status(401).json({ ok: false, error: "Unauthorized" });
  try {
    const report = await runScheduledSocialChecks();
    return res.status(report.ok ? 200 : 503).json(report);
  } catch {
    console.error("[social-connections/cron] scheduled connection check failed");
    return res.status(500).json({ ok: false, error: "scheduled_social_check_failed" });
  }
}

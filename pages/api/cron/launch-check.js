const { safeEqual } = require("../../../lib/storeReturn/apiKey");
const { runScheduledLaunchMonitor } = require("../../../lib/launchMonitor");

export default async function handler(req, res) {
  if (req.method !== "POST") { res.setHeader("Allow", "POST"); return res.status(405).json({ ok: false, error: "Method not allowed" }); }
  const expected = process.env.LAUNCH_CHECK_CRON_SECRET;
  if (!expected) return res.status(503).json({ ok: false, error: "Scheduled launch monitor is not configured." });
  if (!safeEqual(req.headers["x-cron-secret"], expected)) return res.status(401).json({ ok: false, error: "Unauthorized" });
  try {
    const report = await runScheduledLaunchMonitor();
    return res.status(report.ok ? 200 : 503).json(report);
  } catch (error) {
    console.error("[launch-check/cron]", error.message);
    return res.status(500).json({ ok: false, checked: 0, warnings: [], error: "scheduled_monitor_failed" });
  }
}

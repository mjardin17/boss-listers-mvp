// POST /api/cron/signin-watcher — scheduled watcher for the sign-in hub.
// Polls sites whose status is "signed_in", paced sequentially, and marks
// sign-out (posting loungeActivity(kind: signin_expired) for Shelfline) when
// a site no longer shows its signed-in indicator.
// Guarded by x-cron-secret = SIGNIN_WATCHER_CRON_SECRET.
const { isValidCronSecret } = require("../../../lib/stockSyncScheduler");
const { runWatcher } = require("../../../lib/signinWatcher");

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const expected = process.env.SIGNIN_WATCHER_CRON_SECRET;
  if (!expected) return res.status(503).json({ ok: false, error: "Sign-in watcher is not configured." });
  if (!isValidCronSecret(req.headers["x-cron-secret"], expected)) return res.status(401).json({ ok: false, error: "Unauthorized" });
  try {
    const report = await runWatcher();
    return res.status(report.ok ? 200 : 503).json(report);
  } catch {
    console.error("[signin-watcher/cron] scheduled sign-in watch failed");
    return res.status(500).json({ ok: false, error: "signin_watcher_failed" });
  }
}

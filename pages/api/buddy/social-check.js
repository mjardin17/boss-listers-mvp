// GET  /api/buddy/social-check — the last stored result for every posting account
//      (read-only, no call to any social site).
// POST /api/buddy/social-check — run the cheap read-only check now: ONE safe
//      GET per posting account (who-am-I / account info). Nothing is ever posted.
// Results come back with a plain-words reason, the last time each account really
// worked, and the one-tap fix link. Tokens never appear in a response.
const { requireSession, requireOwnerSession } = require("../../../lib/requireSession");
const { runPostingAccountChecks, readStoredAccountChecks } = require("../../../lib/socialAccountProbes");
const { readPostingPhoneAlertHistory, runPostingAccountPhoneCheck } = require("../../../lib/connectionKeeperAlerts");

export default async function handler(req, res) {
  if (req.method === "GET") {
    if (req.query?.alerts === "1") {
      const session = await requireOwnerSession(req, res);
      if (!session) return;
      return res.status(200).json(readPostingPhoneAlertHistory({ env: process.env }));
    }
    const session = await requireSession(req, res);
    if (!session) return;
    try {
      const stored = await readStoredAccountChecks({
        env: process.env,
        tenantId: process.env.PLATFORM_OWNER_TENANT_ID || session.tenantId,
      });
      return res.status(200).json(stored);
    } catch {
      return res.status(200).json({
        ok: false,
        checkedAt: new Date().toISOString(),
        results: [],
        error: "Saved social check results could not be read right now.",
      });
    }
  }

  if (req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  // A live check reads the SHARED owner logins (Facebook Page token, the
  // workspace's social accounts), so it stays owner-only.
  const session = await requireOwnerSession(req, res);
  if (!session) return;
  try {
    const { report, alerts } = await runPostingAccountPhoneCheck({
      env: process.env,
      userId: session.userId || null,
      tenantId: session.tenantId,
      runPostingChecks: runPostingAccountChecks,
    });
    return res.status(200).json({ ...report, alerts });
  } catch {
    console.error("[social-check] live read-only account check failed");
    return res.status(500).json({ ok: false, error: "social_account_check_failed" });
  }
}

// GET /api/channels/pinterest/connect — start tenant-bound Pinterest OAuth.
const { requireSession } = require("../../../../lib/requireSession");
const pinterest = require("../../../../lib/pinterestTenant");

export default async function handler(req, res) {
  if (req.method !== "GET") { res.setHeader("Allow", "GET"); return res.status(405).json({ ok: false, error: "Method not allowed" }); }
  const session = await requireSession(req, res);
  if (!session) return;
  if (session.role !== "owner") return res.status(403).json({ ok: false, error: "Only the workspace owner can connect Pinterest." });
  res.setHeader("Cache-Control", "no-store");
  try {
    if (!pinterest.pinterestAppId() || !pinterest.pinterestAppSecret()) return res.status(503).json({ ok: false, error: "Pinterest sign-in is not configured. Add the Pinterest app ID and secret in the server settings.", reasonCode: "app_not_configured", fixUrl: pinterest.APP_REVIEW_URL });
    const environment = pinterest.pinterestEnvironment();
    if (environment.mode === "trial") {
      const warning = pinterest.trialWarning();
      return res.status(409).json({ ok: false, error: warning.detail, reasonCode: warning.reasonCode, fixUrl: warning.fixUrl, apiEnvironment: environment.mode });
    }
    const redirectUri = pinterest.pinterestRedirectUri(req);
    const state = pinterest.pinterestState(req.query?.boardsWrite === "1");
    await pinterest.storePinterestState(state, { userId: session.userId, tenantId: session.tenantId, redirectUri, apiEnvironment: environment.mode });
    const authUrl = pinterest.pinterestAuthorizationUrl({ state, redirectUri });
    return res.status(200).json({ ok: true, authUrl, apiEnvironment: environment.mode });
  } catch (error) {
    const failure = pinterest.pinterestFailure(error, "Pinterest sign-in could not start. Check the app settings and try again.");
    return res.status(503).json({ ok: false, error: failure.detail, reasonCode: failure.reasonCode, ...(failure.fixUrl ? { fixUrl: failure.fixUrl } : {}) });
  }
}

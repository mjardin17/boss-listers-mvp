// GET /api/channels/pinterest/connect — start tenant-bound Pinterest OAuth.
const crypto = require("node:crypto");
const { requireSession } = require("../../../../lib/requireSession");
const pinterest = require("../../../../lib/pinterestTenant");

export default async function handler(req, res) {
  if (req.method !== "GET") { res.setHeader("Allow", "GET"); return res.status(405).json({ ok: false, error: "Method not allowed" }); }
  const session = await requireSession(req, res);
  if (!session) return;
  try {
    if (!process.env.PINTEREST_APP_ID || !process.env.PINTEREST_APP_SECRET) return res.status(503).json({ ok: false, error: "Set PINTEREST_APP_ID and PINTEREST_APP_SECRET in the server environment." });
    const environment = pinterest.pinterestEnvironment();
    const redirectUri = pinterest.pinterestRedirectUri(req);
    const state = crypto.randomBytes(32).toString("hex");
    await pinterest.storePinterestState(state, { userId: session.userId, tenantId: session.tenantId, redirectUri, apiEnvironment: environment.mode });
    const authUrl = pinterest.pinterestAuthorizationUrl({ state, redirectUri });
    return res.status(200).json({ ok: true, authUrl, apiEnvironment: environment.mode });
  } catch (error) {
    console.error("[pinterest/connect]", error.message);
    return res.status(503).json({ ok: false, error: error.message || "Could not start Pinterest authorization." });
  }
}

// GET /api/channels/pinterest/status — tenant-owned token plus a real profile read.
const { requireSession } = require("../../../../lib/requireSession");
const pinterest = require("../../../../lib/pinterestTenant");

export default async function handler(req, res) {
  if (req.method !== "GET") { res.setHeader("Allow", "GET"); return res.status(405).json({ ok: false, error: "Method not allowed" }); }
  const session = await requireSession(req, res);
  if (!session) return;
  const configured = Boolean(process.env.PINTEREST_APP_ID && process.env.PINTEREST_APP_SECRET);
  try {
    const stored = await pinterest.getPinterestCredentials(session.tenantId);
    if (!stored) return res.status(200).json({ ok: true, configured, connected: false, accountIdentifier: null });
    const credentials = await pinterest.refreshPinterestCredentialsIfNeeded(session.tenantId);
    const profile = await pinterest.pinterestProfile(credentials.accessToken, pinterest.pinterestEnvironment());
    return res.status(200).json({
      ok: true, configured, connected: true,
      accountIdentifier: profile.username ? `@${profile.username}` : stored.accountIdentifier,
      apiEnvironment: credentials.apiEnvironment,
      scopes: credentials.scopes,
      selectedBoardId: credentials.selectedBoardId || null,
      live: { status: "connected", detail: `Pinterest is connected as @${profile.username || "account"}.` },
    });
  } catch (error) {
    return res.status(200).json({ ok: true, configured, connected: true, accountIdentifier: null, live: { status: "configuration_required", detail: error.message } });
  }
}

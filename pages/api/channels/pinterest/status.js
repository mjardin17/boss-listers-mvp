// GET /api/channels/pinterest/status — tenant-owned token plus a real profile read.
const { requireSession } = require("../../../../lib/requireSession");
const pinterest = require("../../../../lib/pinterestTenant");

export default async function handler(req, res) {
  if (req.method !== "GET") { res.setHeader("Allow", "GET"); return res.status(405).json({ ok: false, error: "Method not allowed" }); }
  const session = await requireSession(req, res);
  if (!session) return;
  const configured = Boolean(pinterest.pinterestAppId() && pinterest.pinterestAppSecret());
  try {
    const stored = await pinterest.getPinterestCredentials(session.tenantId);
    if (!stored) {
      // Fall back to PINTEREST_ACCESS_TOKEN / legacy PINTEREST_TOKEN for owner workspace so broken static tokens show honestly.
      const isOwner = process.env.PLATFORM_OWNER_TENANT_ID && String(session.tenantId).toLowerCase() === String(process.env.PLATFORM_OWNER_TENANT_ID).toLowerCase();
      const envToken = isOwner ? String(process.env.PINTEREST_ACCESS_TOKEN || process.env.PINTEREST_TOKEN || "").trim() : "";
      if (!envToken) return res.status(200).json({ ok: true, configured, connected: false, accountIdentifier: null, selectedBoardId: null, selectedBoardName: null });
      try {
        const profile = await pinterest.pinterestProfile(envToken, { apiBase: "https://api.pinterest.com/v5" });
        return res.status(200).json({
          ok: true, configured, connected: true, source: "env",
          accountIdentifier: profile.username ? `@${profile.username}` : null,
          selectedBoardId: process.env.PINTEREST_BOARD_ID || null,
          selectedBoardName: null,
          live: { status: "connected", detail: `Pinterest is connected as @${profile.username || "account"} (env token — reconnect with OAuth for auto-refresh).` },
        });
      } catch (envError) {
        return res.status(200).json({
          ok: true, configured, connected: true, source: "env", accountIdentifier: null,
          selectedBoardId: process.env.PINTEREST_BOARD_ID || null,
          selectedBoardName: null,
          live: { status: "expired", detail: envError.message || "Saved Pinterest token was rejected. Tap Reconnect to sign in with OAuth." },
        });
      }
    }
    const credentials = await pinterest.refreshPinterestCredentialsIfNeeded(session.tenantId);
    const profile = await pinterest.pinterestProfile(credentials.accessToken, pinterest.pinterestEnvironment());
    const now = Date.now();
    const refreshExp = Number(credentials.refreshTokenExpiresAt || 0);
    const accessExp = Number(credentials.expiresAt || 0);
    const soonWindow = pinterest.REFRESH_EARLY_WINDOW_MS || 3 * 86400000;
    const expiringAt = refreshExp > 0 ? refreshExp : (!credentials.refreshToken && accessExp > 0 ? accessExp : 0);
    const expiringSoon = expiringAt > now && expiringAt <= now + soonWindow;
    const daysLeft = expiringSoon ? Math.max(1, Math.ceil((expiringAt - now) / 86400000)) : null;
    return res.status(200).json({
      ok: true, configured, connected: true, source: "store",
      accountIdentifier: profile.username ? `@${profile.username}` : stored.accountIdentifier,
      apiEnvironment: credentials.apiEnvironment,
      scopes: credentials.scopes,
      selectedBoardId: credentials.selectedBoardId || null,
      selectedBoardName: credentials.selectedBoardName || null,
      expiresAt: accessExp ? new Date(accessExp).toISOString() : null,
      refreshTokenExpiresAt: refreshExp ? new Date(refreshExp).toISOString() : null,
      expiringSoon,
      daysLeft,
      live: {
        status: expiringSoon ? "expiring_soon" : "connected",
        detail: expiringSoon
          ? `Pinterest is connected as @${profile.username || "account"}, but its login expires in ${daysLeft} day${daysLeft === 1 ? "" : "s"}. Tap Reconnect soon.`
          : `Pinterest is connected as @${profile.username || "account"}${credentials.selectedBoardName ? ` (board: ${credentials.selectedBoardName})` : credentials.selectedBoardId ? " (board saved)" : " — pick a default board below"}.`,
      },
    });
  } catch (error) {
    return res.status(200).json({ ok: true, configured, connected: true, accountIdentifier: null, live: { status: "configuration_required", detail: error.message } });
  }
}

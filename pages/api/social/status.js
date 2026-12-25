// GET /api/social/status: shared social status used by /social and Connected Accounts.
// The same settings-first, database-second resolver is used by Checker.
const socialMediaAuth = require("../../../lib/socialMediaAuth");
const { requireSession } = require("../../../lib/requireSession");
const { checkSocialAccount } = require("../../../lib/socialAccountHealth");

function uiLiveStatus(result) {
  if (result.status === "working") return { status: "connected", detail: result.detail };
  if (result.status === "expiring_soon") return { status: "expiring_soon", detail: result.detail, daysLeft: result.daysLeft || null };
  if (result.status === "not_connected") return { status: "not_connected", detail: result.detail };
  if (result.status === "expired") return { status: "expired", detail: result.detail };
  if (result.status === "missing_permission") return { status: "missing_scope", detail: result.detail };
  if (result.status === "network_problem") return { status: "checking_again", detail: result.detail };
  return { status: "configuration_required", detail: result.detail };
}

export default async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireSession(req, res);
  if (!session) return;

  const ownerTenant = String(process.env.PLATFORM_OWNER_TENANT_ID || "").trim().toLowerCase();
  const isOwner = ownerTenant && String(session.tenantId || "").toLowerCase() === ownerTenant;
  const wantsLive = req.query.live === "true";
  const platforms = await Promise.all(Object.keys(socialMediaAuth.OAUTH_CONFIGS).map(async (id) => {
    const cfg = socialMediaAuth.OAUTH_CONFIGS[id];
    const result = await checkSocialAccount(id, {
      env: process.env,
      tenantId: session.tenantId,
      userId: session.userId,
      allowSharedSettings: Boolean(isOwner),
      live: wantsLive,
    });
    const pinterest = id === "pinterest" ? require("../../../lib/pinterestTenant") : null;
    const configured = pinterest ? Boolean(pinterest.pinterestAppId() && pinterest.pinterestAppSecret()) : Boolean(cfg.clientId && cfg.clientSecret);
    const connected = Boolean(result.keySaved);
    const trial = pinterest && pinterest.pinterestEnvironment().mode === "trial" ? pinterest.trialWarning() : null;
    const appMissing = pinterest && !configured && !connected ? { reasonCode: "app_not_configured", detail: "Pinterest sign-in is not configured yet. Add the Pinterest app ID and secret in the server settings, then reconnect.", fixUrl: pinterest.APP_REVIEW_URL } : null;
    return {
      id,
      label: cfg.name,
      status: connected ? "connected" : configured ? "configured" : "not_configured",
      configured,
      connected,
      accountIdentifier: result.identifier || null,
      connectedAt: result.connectedAt || null,
      expiresAt: result.expiresAt || null,
      daysLeft: result.daysLeft || null,
      source: result.source,
      ...(trial ? { reasonCode: trial.reasonCode, fixUrl: trial.fixUrl, detail: trial.detail } : pinterest && result.reasonCode ? { reasonCode: result.reasonCode, fixUrl: result.fixUrl, detail: result.detail } : appMissing ? appMissing : {}),
      live: wantsLive ? (trial ? { status: "configuration_required", detail: trial.detail } : uiLiveStatus(result)) : null,
    };
  }));
  return res.status(200).json({ ok: true, platforms });
}

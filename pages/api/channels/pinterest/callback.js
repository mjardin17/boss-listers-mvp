// GET /api/channels/pinterest/callback — one-time state binds OAuth to its tenant.
const pinterest = require("../../../../lib/pinterestTenant");

function returnToApp(redirectUri, res, query = {}) {
  const callback = new URL(redirectUri);
  const destination = new URL("/connected-accounts", callback.origin);
  for (const [key, value] of Object.entries(query)) if (value) destination.searchParams.set(key, value);
  return res.redirect(302, destination.toString());
}

export default async function handler(req, res) {
  if (req.method !== "GET") { res.setHeader("Allow", "GET"); return res.status(405).json({ ok: false, error: "Method not allowed" }); }
  const stateValue = typeof req.query.state === "string" ? req.query.state : "";
  if (!stateValue) return res.status(400).json({ ok: false, error: "Missing Pinterest OAuth state." });
  let state;
  try {
    state = await pinterest.consumePinterestState(stateValue);
  } catch (error) {
    console.warn("[pinterest/callback] state rejected:", error.message);
    return res.status(400).json({ ok: false, error: "Pinterest authorization state was invalid, expired, or already used. Start Connect again." });
  }
  const redirectUri = state.redirect_uri;
  if (req.query.error) return returnToApp(redirectUri, res, { pinterest_error: "authorization_denied" });
  const code = typeof req.query.code === "string" ? req.query.code : "";
  if (!code) return returnToApp(redirectUri, res, { pinterest_error: "missing_code" });
  try {
    const environment = pinterest.pinterestEnvironment(state.api_environment);
    const tokenData = await pinterest.exchangePinterestCode(code, redirectUri, environment);
    const profile = await pinterest.pinterestProfile(tokenData.accessToken, environment);
    if (!profile.username) throw new Error("Pinterest did not return a username. Check that user_accounts:read was approved.");
    const credentials = { ...tokenData, accountIdentifier: `@${profile.username}`, pinterestUserId: profile.id, username: profile.username };
    await pinterest.storePinterestCredentials(state.tenant_id, state.user_id, credentials);
    return returnToApp(redirectUri, res, { pinterest: "connected", thanks: "1" });
  } catch (error) {
    console.error("[pinterest/callback]", error.message);
    return returnToApp(redirectUri, res, { pinterest_error: "connection_failed" });
  }
}

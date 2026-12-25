// GET /api/channels/pinterest/callback — one-time state binds OAuth to its tenant.
const pinterest = require("../../../../lib/pinterestTenant");

function returnToApp(redirectUri, res, query = {}) {
  const destination = redirectUri ? new URL("/connected-accounts", new URL(redirectUri).origin) : new URL("/connected-accounts", "https://boss-listers.invalid");
  for (const [key, value] of Object.entries(query)) if (value) destination.searchParams.set(key, value);
  return res.redirect(302, redirectUri ? destination.toString() : `${destination.pathname}${destination.search}`);
}

export default async function handler(req, res) {
  if (req.method !== "GET") { res.setHeader("Allow", "GET"); return res.status(405).json({ ok: false, error: "Method not allowed" }); }
  res.setHeader("Cache-Control", "no-store");
  const stateValue = typeof req.query?.state === "string" ? req.query.state : "";
  if (!stateValue) return returnToApp(null, res, { pinterest_error: "invalid_state" });
  let state;
  try {
    state = await pinterest.consumePinterestState(stateValue);
  } catch {
    return returnToApp(null, res, { pinterest_error: "invalid_state" });
  }
  const redirectUri = state.redirect_uri;
  if (req.query.error) {
    const error = pinterest.pinterestProviderError(403, { error: req.query.error, error_description: req.query.error_description }, "", "oauth");
    const trial = error.reasonCode === "trial" || error.reasonCode === "app_access";
    return returnToApp(redirectUri, res, { pinterest_error: trial ? "trial" : "authorization_denied" });
  }
  const code = typeof req.query.code === "string" ? req.query.code : "";
  if (!code) return returnToApp(redirectUri, res, { pinterest_error: "missing_code" });
  try {
    const environment = pinterest.pinterestEnvironment(state.api_environment);
    const requestedScopes = pinterest.pinterestRequestedScopes(stateValue);
    const tokenData = await pinterest.exchangePinterestCode(code, redirectUri, environment, { requestedScopes });
    let previous = null;
    try { previous = await pinterest.getPinterestCredentials(state.tenant_id); } catch { /* a failed optional read must not discard a successful sign-in */ }
    const credentials = { ...tokenData };
    if (previous?.selectedBoardId) {
      credentials.selectedBoardId = previous.selectedBoardId;
      credentials.selectedBoardName = previous.selectedBoardName || null;
    }
    if (previous?.accountIdentifier) credentials.accountIdentifier = previous.accountIdentifier;
    await pinterest.storePinterestCredentials(state.tenant_id, state.user_id, credentials);
    return returnToApp(redirectUri, res, { pinterest: "connected", thanks: "1" });
  } catch (error) {
    const failure = pinterest.pinterestFailure(error, "Pinterest sign-in could not be saved. Try Connect again.");
    return returnToApp(redirectUri, res, { pinterest_error: failure.reasonCode === "trial" || failure.reasonCode === "app_access" ? "trial" : failure.reasonCode === "missing_permission" ? "missing_permission" : "connection_failed" });
  }
}

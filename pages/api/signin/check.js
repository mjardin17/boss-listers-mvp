// POST /api/signin/check — check one site's sign-in state and record it.
// Body: { siteId }. Fetches the site's signedInCheck URL (no auth, never a
// password field) and records signed_in / signed_out / check_failed.
// Guarded by the owner session. One check per request; "Check all" fans these
// out with pacing in check-all.js.
const { requireOwnerSession } = require("../../../lib/requireSession");
const { getSite, setSiteStatus, checkSite, ensureInitialized } = require("../../../lib/signinSites");

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireOwnerSession(req, res);
  if (!session) return;
  const { siteId } = req.body || {};
  if (!siteId || typeof siteId !== "string") {
    return res.status(400).json({ ok: false, error: "siteId is required" });
  }
  await ensureInitialized();
  const site = await getSite(siteId);
  if (!site) {
    return res.status(404).json({ ok: false, error: "site_not_found" });
  }
  let status, detail;
  try {
    ({ status, detail } = await checkSite(site));
  } catch (error) {
    status = "check_failed";
    detail = `Check could not complete: ${error.message}`;
    console.error(`[/api/signin/check] ${siteId}:`, error.message);
  }
  const saved = await setSiteStatus(siteId, status);
  return res.status(200).json({ ok: true, siteId, status: saved.status, lastChecked: saved.lastChecked, detail });
}

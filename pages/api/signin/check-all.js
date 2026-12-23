// POST /api/signin/check-all — paced sequential sign-in checks across every site.
// Guarded by the owner session. Checks sites one at a time with a pace delay
// between them so we don't slam any site or fire every request at once.
// Records signed_in / signed_out / check_failed per site.
const { requireOwnerSession } = require("../../../lib/requireSession");
const { listSites, setSiteStatus, checkSite, ensureInitialized } = require("../../../lib/signinSites");
const { PACE_MS } = require("../../../lib/signinWatcher");

function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireOwnerSession(req, res);
  if (!session) return;
  await ensureInitialized();
  const sites = await listSites();
  const results = [];
  let signedIn = 0;
  let signedOut = 0;
  let failed = 0;
  for (const site of sites) {
    let status, detail;
    try {
      ({ status, detail } = await checkSite(site));
    } catch (error) {
      status = "check_failed";
      detail = `Check could not complete: ${error.message}`;
      console.error(`[/api/signin/check-all] ${site.id}:`, error.message);
    }
    const saved = await setSiteStatus(site.id, status);
    results.push({ siteId: site.id, name: site.name, status: saved.status, lastChecked: saved.lastChecked, detail });
    if (status === "signed_in") signedIn += 1;
    else if (status === "signed_out") signedOut += 1;
    else failed += 1;
    // Pace between sites so we don't hammer any one site.
    await sleep(PACE_MS);
  }
  return res.status(200).json({
    ok: true,
    checked: results.length,
    signedIn,
    signedOut,
    failed,
    results,
  });
}

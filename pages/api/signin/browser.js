// POST /api/signin/browser — open Buddy's browser to a site's sign-in page.
// Body: { siteId }. Looks the site up in config/sites.json and launches
// Buddy's persistent browser at its loginUrl so Joshua can sign in himself.
// Guarded by the owner session. Buddy's browser never types or sees Joshua's
// password — Josh types it on the site's own login page, in the browser
// window he takes over. The profile (.buddy-browser-profile) is local and
// git-ignored; nothing is ever saved to the server.
const { requireOwnerSession } = require("../../../lib/requireSession");
const { getSite } = require("../../../lib/signinSites");
const { browser } = require("../../../lib/buddy/browser");

export const config = { maxDuration: 180 };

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
  const site = await getSite(siteId);
  if (!site) {
    return res.status(404).json({ ok: false, error: "site_not_found" });
  }
  const url = site.loginUrl;
  if (!url || url === "check") {
    return res.status(400).json({ ok: false, error: `No confirmed sign-in URL for ${site.name} yet.` });
  }
  try {
    const result = await browser.beginTask({ task: `Sign in to ${site.name}`, url });
    return res.status(200).json({ ok: true, siteId, site: site.name, url: site.loginUrl, ...result });
  } catch (error) {
    console.error(`[/api/signin/browser] ${siteId}:`, error.message);
    return res.status(400).json({ ok: false, error: error.message || "Could not open Buddy's browser." });
  }
}

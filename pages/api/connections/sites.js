// GET /api/connections/sites — read-only site list for the sign-in hub.
// Guarded by the Empire shared key (X-Empire-Key) so Shelfline and other
// Empire services can read the same site list BossListers uses. Never returns
// passwords, tokens, or credentials — ids, names, groups, login URLs, and the
// last-known sign-in status only.
const { requireEmpireKey } = require("../../../lib/requireEmpireKey");
const { listSites } = require("../../../lib/signinSites");

export default async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  if (!requireEmpireKey(req, res)) return;
  try {
    const sites = await listSites();
    res.setHeader("Cache-Control", "no-store");
    return res.status(200).json({ ok: true, sites, count: sites.length });
  } catch (error) {
    console.error("[/api/connections/sites] failed:", error.message);
    return res.status(500).json({ ok: false, error: "could_not_load_sites" });
  }
}

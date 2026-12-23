// GET /api/signin/sites — the sign-in hub site list with per-site status.
// Guarded by the owner session: only the platform owner can read the live
// sign-in status of sites tracked in config/sites.json. Read-only — returns
// ids, names, groups, login URLs, and the last-known status only. Never
// passwords, tokens, or credentials.
const { requireOwnerSession } = require("../../../lib/requireSession");
const { listSites } = require("../../../lib/signinSites");

export default async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireOwnerSession(req, res);
  if (!session) return;
  try {
    const sites = await listSites();
    res.setHeader("Cache-Control", "no-store");
    return res.status(200).json({ ok: true, sites, count: sites.length });
  } catch (error) {
    console.error("[/api/signin/sites] failed:", error.message);
    return res.status(500).json({ ok: false, error: "could_not_load_sites" });
  }
}

// POST /api/signin/signout-everywhere — nuclear sign-out for the sign-in hub.
// Clears Buddy's persistent browser profile (.buddy-browser-profile, local and
// git-ignored) and resets every tracked site's sign-in status, then posts
// loungeActivity(kind: signin_expired) for sites that were signed in so
// Shelfline can react. Guarded by the owner session.
// Never touches passwords — there are none stored. Sessions only.
const fs = require("node:fs");
const path = require("node:path");
const { requireOwnerSession } = require("../../../lib/requireSession");
const { listSites, clearAllStatuses } = require("../../../lib/signinSites");
const { postLoungeActivity } = require("../../../lib/buddy/loungeActivity");

const PROFILE_DIR = path.join(process.cwd(), ".buddy-browser-profile");

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireOwnerSession(req, res);
  if (!session) return;
  try {
    const sites = await listSites();
    const wasSignedIn = sites.filter((s) => s.status === "signed_in");
    // Post a "sign in again" banner for each site that was signed in.
    for (const site of wasSignedIn) {
      await postLoungeActivity({
        source: "bosslisters",
        kind: "signin_expired",
        title: `Sign in again: ${site.id}`,
        text: `Signed out everywhere. ${site.name} needs a fresh sign-in in Buddy's browser.`,
        outcome: "unknown",
      });
    }
    // Reset every tracked site's persisted sign-in status.
    const cleared = await clearAllStatuses();
    // Clear Buddy's persistent browser profile (signed-in sessions live here,
    // locally and never committed to git). Recreated on next launch.
    let profileCleared = false;
    try {
      if (fs.existsSync(PROFILE_DIR)) {
        fs.rmSync(PROFILE_DIR, { recursive: true, force: true });
        profileCleared = true;
      }
    } catch (error) {
      console.error("[/api/signin/signout-everywhere] could not clear profile:", error.message);
    }
    return res.status(200).json({
      ok: true,
      cleared,
      expired: wasSignedIn.length,
      profileCleared,
    });
  } catch (error) {
    console.error("[/api/signin/signout-everywhere] failed:", error.message);
    return res.status(500).json({ ok: false, error: "signout_everywhere_failed" });
  }
}

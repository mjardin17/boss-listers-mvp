"use strict";
// lib/signinWatcher.js
// Scheduled watcher for the BossListers sign-in hub.
// It polls sites whose status is "signed_in", paces them sequentially, and:
//   - marks sign-out when the signed-in check URL no longer shows the signed-in indicator
//   - posts loungeActivity(kind: signin_expired) so Shelfline can react
//   - sets "Sign in again" banner state for that site
// It never writes a password — statuses only, never credentials.

const { postLoungeActivity, readLoungeActivity } = require("./buddy/loungeActivity");
const { listSites, setSiteStatus, isStale, ensureInitialized } = require("./signinSites");

// Pacing between consecutive signed-in checks (ms), so we don't hammer sites.
const PACE_MS = 4000;
// Only re-check "signed_in" sites — never_checked / signed_out sites are checked
// from the UI "Check all" button instead.
const WATCHER_STATUS = "signed_in";

let running = false;

function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

// Is there already a recent "sign_in_again" banner for this site?
// readLoungeActivity returns recent activity; we filter client-side by kind + siteId.
async function bannerExists(siteId) {
  try {
    const activities = await readLoungeActivity({ limit: 200 });
    const list = Array.isArray(activities?.activity) ? activities.activity : [];
    return list.some(
      (a) => a.kind === "signin_expired" && typeof a.title === "string" && a.title.includes(`: ${siteId}`)
    );
  } catch {
    return false;
  }
}

async function markSignedOut(siteId) {
  await setSiteStatus(siteId, "signed_out");
  // Create the "Sign in again" banner as a lounge activity that Shelfline can read.
  await postLoungeActivity({
    source: "bosslisters",
    kind: "signin_expired",
    title: `Sign in again: ${siteId}`,
    text: `Signed out of ${siteId}. Sign in again when you're ready.`,
    siteId,
    outcome: "unknown",
  });
}

async function runWatcher() {
  if (running) return { ok: false, error: "watcher_already_running" };
  running = true;
  let checked = 0;
  let expired = 0;
  try {
    await ensureInitialized();
    const sites = await listSites();
    const due = sites.filter((s) => s.status === WATCHER_STATUS && isStale(s));

    for (const site of due) {
      checked += 1;
      let signedIn = false;
      try {
        const check = site.signedInCheck;
        if (check && check.url) {
          // Probe the check URL for sign-in state (no auth, never a password field).
          // visibleWhenSignedIn = text present when signed in.
          // visibleWhenSignedOut = text present when signed out (takes precedence).
          const signedInNeedles = Array.isArray(check.visibleWhenSignedIn)
            ? check.visibleWhenSignedIn
            : check.visibleWhenSignedIn
            ? [String(check.visibleWhenSignedIn)]
            : [];
          const signedOutNeedles = Array.isArray(check.visibleWhenSignedOut)
            ? check.visibleWhenSignedOut
            : check.visibleWhenSignedOut
            ? [String(check.visibleWhenSignedOut)]
            : [];
          const res = await fetch(check.url, {
            method: "GET",
            headers: { "Cache-Control": "no-cache", "Accept": "text/html,*/*" },
          });
          const html = res.ok ? await res.text() : "";
          const lower = html.toLowerCase();
          const showsSignedOut = signedOutNeedles.some((needle) =>
            lower.includes(String(needle).toLowerCase())
          );
          const showsSignedIn = signedInNeedles.some((needle) =>
            lower.includes(String(needle).toLowerCase())
          );
          // A signed-out indicator wins: the site explicitly says "sign in".
          signedIn = !showsSignedOut && showsSignedIn;
        } else {
          // No usable check → cannot confirm; treat as not signed in.
          signedIn = false;
        }
      } catch {
        signedIn = false;
      }

      if (!signedIn) {
        expired += 1;
        await markSignedOut(site.id);
      }

      // Pace requests so we don't slam any one site or fire everything at once.
      await sleep(PACE_MS);
    }

    return { ok: true, checked, expired };
  } catch (error) {
    console.error("[signinWatcher] watcher failed:", error);
    return { ok: false, error: error.message || "watcher_failed" };
  } finally {
    running = false;
  }
}

module.exports = {
  runWatcher,
  markSignedOut,
  bannerExists,
  PACE_MS,
};

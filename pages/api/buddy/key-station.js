// pages/api/buddy/key-station.js
// Key Station API (owner session only, like /api/buddy/browser).
// One screen + this route drive the EXISTING Buddy browser through
// sign-in / sign-up / reconnect jobs (lib/keyStation.js). The assistant
// fills only non-secret saved-settings fields; passwords come only from
// the encrypted vault; codes, CAPTCHAs, payment, terms and consent always
// wait for Josh in the same window ("Done, continue" resumes). Nothing
// here accepts a password, code, token, or card value in a request body —
// the only typed values are Josh's own takeover keys, which are inserted
// into the browser and never logged or stored (existing browser rule).
//
//   GET                       → station status (+ live screenshot, steps)
//   POST { action:"start", siteId, mode }   → open the job in Buddy's browser
//   POST { action:"continue" }              → "Done, continue" after a Your-turn pause
//   POST { action:"takeover" | "giveback" } → hand the browser to/from Josh
//   POST { action:"click", x,y,width,height } / { action:"type", text }
//   POST { action:"finish-social" }         → server-side OAuth finish (socials)
//   POST { action:"complete-ebay" }         → after the page saved eBay's callback
//   POST { action:"cancel" }                → close the station job/browser

import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { requireOwnerSession } = require("../../../lib/requireSession");
export const config = { maxDuration: 180 };

let localStation = null;
function ensureStation() {
  if (localStation) return localStation;
  const { station } = require("../../../lib/keyStation");
  localStation = station;
  return localStation;
}

export default async function handler(req, res) {
  if (!["GET", "POST"].includes(req.method)) {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireOwnerSession(req, res);
  if (!session) return;
  const station = ensureStation();
  const { browser } = require("../../../lib/buddy/browser");

  if (req.method === "GET") {
    const out = await station.status({ userId: session.userId, tenantId: session.tenantId });
    return res.status(200).json({ ok: true, ...out });
  }

  const { action } = req.body || {};
  try {
    if (action === "start") {
      const out = await station.start({
        siteId: req.body.siteId,
        mode: req.body.mode || "signin",
        userId: session.userId,
        tenantId: session.tenantId,
        email: session.email || "",
      });
      return res.status(200).json({ ok: true, ...out });
    }
    if (action === "continue") {
      const out = await station.continueRun();
      return res.status(200).json({ ok: true, ...out });
    }
    if (action === "takeover") return res.status(200).json({ ok: true, ...(await browser.setMode("human")), station: station.statusSnapshot().steps });
    if (action === "giveback") {
      await browser.setMode("buddy");
      const out = await station.continueRun();
      return res.status(200).json({ ok: true, ...out });
    }
    if (action === "click") return res.status(200).json({ ok: true, ...(await browser.click(req.body)), station: station.statusSnapshot().steps });
    if (action === "type") return res.status(200).json({ ok: true, ...(await browser.type(req.body.text)), station: station.statusSnapshot().steps });
    if (action === "finish-social") {
      const out = await station.finishSocial();
      return res.status(200).json({ ok: true, ...out });
    }
    if (action === "complete-ebay") {
      const out = await station.completeEbay();
      return res.status(200).json({ ok: true, ...out });
    }
    if (action === "cancel") {
      const out = await station.cancel();
      return res.status(200).json({ ok: true, ...out });
    }
    return res.status(400).json({ ok: false, error: "Unknown Key Station action." });
  } catch (error) {
    return res.status(400).json({ ok: false, error: error.message || "The Key Station could not do that step." });
  }
}

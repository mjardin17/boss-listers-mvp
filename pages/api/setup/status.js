// GET /api/setup/status
// The Setup Guide state for the signed-in customer: each step with its real
// check result, the blockers (what is missing and where to get it), the free
// trial counter, and whether the help chat is available. Read-only apart from
// the progress memory the service saves for steps that just passed.

const { requireSession } = require("../../../lib/requireSession");
const { getGuideState } = require("../../../lib/setupGuide/service");
const { getTrialStatus } = require("../../../lib/trial/trialGate");
const { PLAN_CHOICES } = require("../../../lib/trial/trialPolicy");

export default async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireSession(req, res);
  if (!session) return;
  try {
    const [guide, trial] = await Promise.all([getGuideState(session), getTrialStatus(session)]);
    return res.status(200).json({ ok: true, ...guide, trial, plans: PLAN_CHOICES });
  } catch (err) {
    console.error("[api/setup/status]", err.message);
    return res.status(500).json({ ok: false, error: "Could not check your setup right now. Try again in a moment." });
  }
}

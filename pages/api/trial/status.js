// GET /api/trial/status
// Free-trial counter for the caller's tenant: how many free actions are left,
// whether the next one is the last, and the plan choices once they run out.

const { requireSession } = require("../../../lib/requireSession");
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
    const trial = await getTrialStatus(session);
    return res.status(200).json({ ok: true, trial, plans: PLAN_CHOICES });
  } catch (err) {
    console.error("[api/trial/status]", err.message);
    return res.status(500).json({ ok: false, error: "Could not read your free-trial count right now." });
  }
}

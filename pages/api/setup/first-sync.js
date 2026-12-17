// POST /api/setup/first-sync
// Runs the first eBay stock sync from the Setup Guide. Refused (409) until eBay
// is really connected. Counts as one free trial action only after it succeeds.

const { requireSession } = require("../../../lib/requireSession");
const { runFirstSync } = require("../../../lib/setupGuide/service");
const { sendTrialExhausted, TrialExhaustedError } = require("../../../lib/trial/trialGate");

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireSession(req, res);
  if (!session) return;
  try {
    const result = await runFirstSync(session);
    return res.status(200).json({ ok: true, ...result });
  } catch (err) {
    if (err instanceof TrialExhaustedError) return sendTrialExhausted(res, err);
    if (err.statusCode === 409) return res.status(409).json({ ok: false, error: err.message });
    if (err.statusCode === 502) {
      return res.status(502).json({ ok: false, error: err.message });
    }
    console.error("[api/setup/first-sync]", err.message);
    return res.status(500).json({ ok: false, error: "The first sync didn't finish. Try again in a moment." });
  }
}

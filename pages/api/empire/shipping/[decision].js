const { checkEditKey } = require("../../../../lib/readOnlyFeed");
const { createClient } = require("@supabase/supabase-js");
const shippingSaver = require("../../../../lib/buddy/shippingSaver");
export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).end();
  const check = checkEditKey(req.headers);
  if (!check.ok) return res.status(check.status).json(check);
  if (process.env.READ_FEED_KEY?.trim() === process.env.EDIT_FEED_KEY?.trim()) return res.status(503).end();
  if (!["approve", "decline"].includes(req.query.decision) || typeof req.body?.id !== "string")
    return res.status(400).end();
  try {
    const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
    const owner = process.env.PLATFORM_OWNER_TENANT_ID;
    const today = require("../../../../lib/readOnlyFeed").localDateKey(
      new Date(),
      process.env.MORNING_RUN_TIMEZONE || "America/New_York",
    );
    const state = await shippingSaver.decide(db, owner, today, req.body.id, req.query.decision === "approve");
    return res.json({
      ok: true,
      ...state,
      message:
        state.state === "acknowledged"
          ? "Marked reviewed. The label is bought by hand; Buddy never buys one."
          : "Plan declined.",
    });
  } catch {
    return res.status(409).json({ ok: false, error: "Check the stored plan before retrying." });
  }
}

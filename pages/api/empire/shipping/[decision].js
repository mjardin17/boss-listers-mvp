const { checkEditKey } = require("../../../../lib/readOnlyFeed");
const { createClient } = require("@supabase/supabase-js");
const shippingSaver = require("../../../../lib/buddy/shippingSaver");
const labelBuyer = require("../../../../lib/buddy/labelBuyer");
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
    if (req.query.decision === "approve") {
      // The explicit approve IS the owner's tap: buy the chosen Shippo rate,
      // upload tracking to the eBay order and record the label cost.
      const api = new (require("../../../../lib/channels/apiConnectors").EbayConnector)();
      const token = await api._getAccessToken(owner);
      const outcome = await labelBuyer.approveAndBuy(db, owner, today, req.body.id, {
        token,
        request: fetch,
      });
      return res.json({ ok: outcome.state === "purchased", ...outcome });
    }
    const state = await shippingSaver.decide(db, owner, today, req.body.id, false);
    return res.json({ ok: true, ...state, message: "Plan declined. Nothing was bought." });
  } catch {
    return res.status(409).json({ ok: false, error: "Check the stored plan before retrying." });
  }
}

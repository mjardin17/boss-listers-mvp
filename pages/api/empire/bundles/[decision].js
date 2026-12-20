const { checkEditKey } = require("../../../../lib/readOnlyFeed");
const { createClient } = require("@supabase/supabase-js");
const bundleOffers = require("../../../../lib/buddy/bundleOffers");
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
    // Approve performs the real eBay Negotiation API send; an eBay failure is
    // stored as `failed` with the prepared message for a manual Seller Hub send.
    const api = new (require("../../../../lib/channels/apiConnectors").EbayConnector)();
    const token = await api._getAccessToken(owner);
    const result = await bundleOffers.decide(db, owner, today, req.body.id, req.query.decision, {
      token,
      request: fetch,
    });
    return res.json({
      ok: result.state === "sent" || result.state === "declined",
      ...result,
      message:
        result.state === "sent"
          ? "Offer sent to the listing's interested buyers."
          : result.state === "declined"
            ? "Offer declined. Nothing was sent."
            : result.error || "The eBay send did not go through.",
    });
  } catch {
    return res
      .status(409)
      .json({ ok: false, error: "Check the stored offer, eBay connection and margin before retrying." });
  }
}

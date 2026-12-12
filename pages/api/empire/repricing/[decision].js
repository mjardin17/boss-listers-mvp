const { checkEditKey } = require("../../../../lib/readOnlyFeed");
const { pricing } = require("../../../../lib/buddy/pricingReview");
export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).end();
  const check = checkEditKey(req.headers);
  if (!check.ok) return res.status(check.status).json(check);
  if (process.env.READ_FEED_KEY?.trim() === process.env.EDIT_FEED_KEY?.trim()) return res.status(503).end();
  if (!["approve", "decline"].includes(req.query.decision) || typeof req.body?.id !== "string")
    return res.status(400).end();
  try {
    return res.json({ ok: true, ...(await pricing().decide(req.body.id, req.query.decision)) });
  } catch {
    return res
      .status(409)
      .json({ ok: false, error: "Check current proposal, stock, price and minimum margin." });
  }
}

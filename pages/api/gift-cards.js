const { requireOwnerSession } = require("../../lib/requireSession");
const { getGiftCardDeals } = require("../../lib/giftCards/cache");

export default async function handler(req, res) {
  if (req.method !== "GET") { res.setHeader("Allow", "GET"); return res.status(405).json({ ok: false, error: "Method not allowed" }); }
  const session = await requireOwnerSession(req, res);
  if (!session) return;
  res.setHeader("Cache-Control", "private, no-store, max-age=0");
  try {
    const deals = await getGiftCardDeals();
    return res.status(200).json(deals);
  } catch {
    return res.status(503).json({ ok: false, error: "Gift-card deal feeds are temporarily unavailable. No purchase was made." });
  }
}

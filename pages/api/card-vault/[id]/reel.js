// POST /api/card-vault/:id/reel
// Authenticated, customer-scoped Remotion render. The MP4 is saved in that
// customer's private Supabase Storage folder and can only be signed by them.
// Shared core lives in lib/cardReel.js (also used by the Buddy confirm card).

const { requireSession } = require("../../../../lib/requireSession");
const { enforceCustomerRateLimit } = require("../../../../lib/customerRateLimit");
const { renderCardReel, cardReelDownloadUrl, parseCardId } = require("../../../../lib/cardReel");

export const config = {
  api: { bodyParser: { sizeLimit: "1mb" } },
  maxDuration: 300,
};

export default async function handler(req, res) {
  if (req.method !== "POST" && req.method !== "GET") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  const session = await requireSession(req, res);
  if (!session) return;
  const cardId = parseCardId(req.query?.id);
  if (!cardId) return res.status(400).json({ ok: false, error: "Invalid card id." });

  if (req.method === "GET") {
    const out = await cardReelDownloadUrl({ session, cardId });
    return res.status(out.status).json(out.json);
  }

  if (!await enforceCustomerRateLimit(session, res, "card-showcase-reel", { max: 3, windowSeconds: 3600 })) return;

  const out = await renderCardReel({ session, cardId });
  return res.status(out.status).json(out.json);
}

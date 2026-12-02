// pages/api/listofa/tools.js
// POST { tool: "profit" | "comps" | "listing" | "max-buy", ... } -> the Listofa AI tools, offline and free.
//   profit   { marketplace?, listPrice, cogs?, shippingCharged?, actualPostage?, promotedRate?, referralRate?, fbaFee? }
//   comps    { prices: [sold prices you have], activeCount? }
//   listing  { facts: { title, brand, model, condition, color, size, features[], ... } }  -> drafted listing + limit checks
//   max-buy  { listPrice, actualPostage?, promotedRate?, targetProfit? }
// Signed-in users only. It calculates and drafts; it never posts, lists or changes anything.
const { requireSession } = require("../../../lib/requireSession");
const { calculateProfit, maxBuyPrice } = require("../../../lib/listofa/profitCalculator");
const { summarizeComps } = require("../../../lib/listofa/compsSummary");
const { draftListing, checkListing } = require("../../../lib/listofa/listingWriter");

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireSession(req, res);
  if (!session) return;
  const body = req.body && typeof req.body === "object" ? req.body : {};
  switch (body.tool) {
    case "profit":
      return res.status(200).json({ ok: true, profit: calculateProfit(body) });
    case "max-buy":
      return res.status(200).json({ ok: true, maxBuyPrice: maxBuyPrice(body, body.targetProfit) });
    case "comps": {
      const comps = summarizeComps(body.prices, { activeCount: body.activeCount });
      return res.status(comps.ok ? 200 : 400).json({ ok: comps.ok, comps });
    }
    case "listing": {
      if (!body.facts || typeof body.facts !== "object") return res.status(400).json({ ok: false, error: "Send facts about the item" });
      const listing = draftListing(body.facts);
      return res.status(200).json({ ok: true, listing, check: checkListing(listing) });
    }
    default:
      return res.status(400).json({ ok: false, error: "Choose a tool: profit, comps, listing or max-buy" });
  }
}

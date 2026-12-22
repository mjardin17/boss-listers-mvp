// pages/api/listofa/tools.js
// POST { tool, ... } -> the Listofa AI tools. Draft and research only: nothing here posts, lists, buys, or contacts anyone.
// Free tools (no AI, no network):
//   profit, max-buy, comps, listing, vero, boxem (brand + category lookups), fba, temu, alibaba, arbitrage, pin-copy, pin-svg
// Tools that use BossListers' existing AI step when it is configured (and fall back to the free path when it is not):
//   listing-ai, vero-ai, arbitrage-ai, pin-copy-ai
// Signed-in users only.
const { requireSession } = require("../../../lib/requireSession");
const { calculateProfit, maxBuyPrice } = require("../../../lib/listofa/profitCalculator");
const { summarizeComps } = require("../../../lib/listofa/compsSummary");
const { draftListing, checkListing } = require("../../../lib/listofa/listingWriter");
const { writeListingWithAi } = require("../../../lib/listofa/listingAi");
const { checkVero, buildVeroPrompt, mergeVero } = require("../../../lib/listofa/vero");
const boxem = require("../../../lib/listofa/boxem");
const arb = require("../../../lib/listofa/arbitrage");
const sourcing = require("../../../lib/listofa/sourcing");
const pin = require("../../../lib/listofa/pinGraphic");
const { runAiJson } = require("../../../lib/listofa/aiStep");

const AI_OFF = "AI is not configured on this server; the free result is shown.";
const send = (res, status, payload) => res.status(status).json(payload);

async function withAi(prompt, free) {
  try {
    return { ai: await runAiJson(prompt), aiError: null };
  } catch (e) {
    return { ai: null, aiError: e && e.code === "ai_off" ? AI_OFF : "The AI step failed; the free result is shown." };
  }
}

async function run(body, res) {
  switch (body.tool) {
    case "profit": return send(res, 200, { ok: true, profit: calculateProfit(body) });
    case "max-buy": return send(res, 200, { ok: true, maxBuyPrice: maxBuyPrice(body, body.targetProfit) });
    case "comps": { const comps = summarizeComps(body.prices, { activeCount: body.activeCount }); return send(res, comps.ok ? 200 : 400, { ok: comps.ok, comps }); }
    case "listing": {
      if (!body.facts || typeof body.facts !== "object") return send(res, 400, { ok: false, error: "Send facts about the item" });
      const listing = draftListing(body.facts);
      return send(res, 200, { ok: true, listing, check: checkListing(listing) });
    }
    case "listing-ai": {
      if (!body.facts || typeof body.facts !== "object") return send(res, 400, { ok: false, error: "Send facts about the item" });
      return send(res, 200, { ok: true, ...(await writeListingWithAi({ facts: body.facts, notes: body.notes, itemTitle: body.itemTitle })) });
    }
    case "vero": return send(res, 200, { ok: true, result: checkVero(body) });
    case "vero-ai": {
      const screen = checkVero(body);
      const { ai, aiError } = await withAi(buildVeroPrompt(body));
      return send(res, 200, { ok: true, result: mergeVero(screen, ai), aiUsed: Boolean(ai), aiError });
    }
    case "boxem":
      if (body.brand) return send(res, 200, boxem.ungatePlan(body.brand));
      return send(res, 200, { ok: true, note: boxem.NOTE, categories: boxem.categories(), brands: boxem.listBrands({ category: body.category, autoOnly: Boolean(body.autoOnly) })
        .map((b) => ({ brand: b.brand, category: b.category, autoUngateEligible: b.autoUngateEligible, approvalOddsPercent: b.autoUngateProbability, difficulty: b.difficultyScore })) });
    case "fba": return send(res, 200, { ok: true, fba: boxem.fbaEconomics(body) });
    case "temu": { const r = sourcing.evaluateTemu(body); return send(res, r.ok ? 200 : 400, r); }
    case "alibaba": { const r = sourcing.evaluateAlibaba(body); return send(res, r.ok ? 200 : 400, r); }
    case "arbitrage": { const r = arb.evaluateArbitrage(body); return send(res, r.ok ? 200 : 400, r); }
    case "arbitrage-ai": {
      const { ai, aiError } = await withAi(arb.buildArbitragePrompt(body));
      if (!ai) return send(res, 503, { ok: false, aiUsed: false, error: aiError, hint: "Use the free 'arbitrage' tool with source cost and sold prices you saw." });
      return send(res, 200, { ok: true, aiUsed: true, provenance: "estimated_inferred_ai", opportunities: arb.normalizeOpportunities(ai, { minMargin: Number(body.minMargin) || 30 }),
        note: "Ideas to check, not facts. Every money figure was recomputed here from the AI's raw prices; confirm sold prices before buying." });
    }
    case "pin-copy": return send(res, 200, { ok: true, copy: pin.fallbackPinCopy(body) });
    case "pin-copy-ai": {
      const { ai, aiError } = await withAi(pin.buildPinCopyPrompt(body));
      return send(res, 200, { ok: true, copy: ai ? pin.normalizePinCopy(ai, body) : pin.fallbackPinCopy(body), aiUsed: Boolean(ai), aiError });
    }
    case "pin-svg": {
      const copy = body.copy && typeof body.copy === "object" ? pin.normalizePinCopy(body.copy, body) : pin.fallbackPinCopy(body);
      return send(res, 200, { ok: true, svg: pin.renderPinSvg(copy, { price: Number(body.price) || 0, comparePrice: Number(body.comparePrice) || 0, imageDataUrl: body.imageDataUrl, theme: body.theme }), copy });
    }
    default:
      return send(res, 400, { ok: false, error: "Choose a tool: profit, max-buy, comps, listing, listing-ai, vero, vero-ai, boxem, fba, temu, alibaba, arbitrage, arbitrage-ai, pin-copy, pin-copy-ai or pin-svg" });
  }
}

export const config = { api: { bodyParser: { sizeLimit: "8mb" } } };   // pin-svg may carry one photo as a data URL

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireSession(req, res);
  if (!session) return;
  const body = req.body && typeof req.body === "object" ? req.body : {};
  try {
    return await run(body, res);
  } catch (e) {
    console.error("[listofa/tools] failed:", e && e.message);
    return res.status(500).json({ ok: false, error: "That tool failed" });
  }
}

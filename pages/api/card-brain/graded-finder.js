// POST/GET /api/card-brain/graded-finder — "Worth grading?" candidate finder.
//
// GET   : settings + source catalog (for the settings screen)
// PUT   : { settings } — save grading fee, shipping, chance table, thresholds,
//         source weights, own-sales archive path
// POST  : { action: "analyze", batchId, cards } — run the finder over raw
//         cards (from a Card Brain batch or a plain list), spending the
//         monthly SoldComps budget on the top raw values first
// POST  : { action: "refresh", cardId, grader, grade, fields } — refresh one
//         card's graded sold comps, spending credits only on this tap
// POST  : { action: "export", run } — CSV of the "Send to grade" shortlist
//
// Graded lookups cost ~21 credits each (SoldComps limit=1). They are gated
// by the real free balance (GET /v1/usage, which costs nothing) and never
// run silently.

"use strict";

const { requireSession } = require("../../../lib/requireSession");
const { enforceTenantRateLimit } = require("../../../lib/rateLimit");
const { getBatch } = require("../../../lib/cardBrainBatch");
const { soldCompsGrade, creditStatus, usageStatus } = require("../../../lib/intake/soldComps");
const { clearCachedGrade, readCachedGrade } = require("../../../lib/intake/soldCompsCache");
const { readSettings, writeSettings, runBatch, exportShortlistCsv } = require("../../../lib/gradedFinder");
const { getPlugins } = require("../../../lib/priceSources");

const COST_PER_LOOKUP = 21; // SoldComps: 20 per search + 1 sale returned (limit=1)
const GRADED_LOOKUPS_PER_CARD = 2; // PSA 10 and PSA 9

export const config = { api: { bodyParser: { sizeLimit: "1mb" } }, maxDuration: 60 };

function catalog() {
  return getPlugins().map((p) => ({
    name: p.name,
    label: p.label,
    kind: p.kind,
    terms: p.terms,
    enabled: p.enabled,
    weight: p.weight,
  }));
}

/** Real monthly balance from the free GET /v1/usage, falling back to local tracking. */
async function loadCreditBudget() {
  try {
    const usage = await usageStatus(); // costs nothing
    if (usage.ok) return { remaining: usage.remaining, used: usage.used };
  } catch { /* fall back to local below */ }
  const local = creditStatus();
  return { remaining: local.remaining, used: local.used };
}

function cardsFromBatch(batch, forceGradedById) {
  return (batch.items || [])
    .filter((item) => item.identification && item.identification.status === "confirmed" && item.identification.fields.graded !== true)
    .map((item) => {
      const fields = item.identification.fields || {};
      return {
        id: item.id,
        cardId: item.identification.cardId || null,
        ordinal: item.ordinal,
        fields,
        conditionCheck: item.conditionCheck || null,
        forceGraded: Boolean(forceGradedById && forceGradedById[item.id]),
        filename: item.filename,
      };
    });
}

export default async function handler(req, res) {
  if (req.method === "GET") {
    const session = await requireSession(req, res);
    if (!session) return undefined;
    if (!enforceTenantRateLimit(session, res, "card-brain-graded-finder-get", { max: 60 })) return undefined;
    res.setHeader("Cache-Control", "private, no-store, max-age=0");
    return res.status(200).json({ ok: true, settings: readSettings(), plugins: catalog() });
  }

  if (req.method === "PUT") {
    const session = await requireSession(req, res);
    if (!session) return undefined;
    if (!enforceTenantRateLimit(session, res, "card-brain-graded-finder-put", { max: 30 })) return undefined;
    res.setHeader("Cache-Control", "private, no-store, max-age=0");
    try {
      const settings = writeSettings(req.body && req.body.settings ? req.body.settings : {});
      return res.status(200).json({ ok: true, settings });
    } catch (err) {
      return res.status(400).json({ ok: false, error: err?.message || "Could not save settings." });
    }
  }

  if (req.method !== "POST") {
    res.setHeader("Allow", "GET, PUT, POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireSession(req, res);
  if (!session) return undefined;
  if (!enforceTenantRateLimit(session, res, "card-brain-graded-finder-post", { max: 30 })) return undefined;
  res.setHeader("Cache-Control", "private, no-store, max-age=0");

  const body = req.body || {};
  const action = String(body.action || "analyze").trim();
  const tenantId = session.tenantId || session.userId;

  try {
    if (action === "analyze") {
      const budget = await loadCreditBudget();
      let cards = Array.isArray(body.cards) ? body.cards : [];
      if (!cards.length && body.batchId) {
        const batch = await getBatch(tenantId, body.batchId);
        if (!batch) return res.status(404).json({ ok: false, error: "Batch not found." });
        cards = cardsFromBatch(batch, body.forceGradedById || {});
      }
      const run = await runBatch({ cards, settings: readSettings(), fetchImpl: fetch, creditBudget: budget });
      return res.status(200).json({ ok: true, run, creditBudget: run.creditBudget });
    }

    if (action === "refresh") {
      const { cardId, grader, grade, fields } = body;
      if (!cardId || !grader || !grade) {
        return res.status(400).json({ ok: false, error: "cardId, grader and grade are required." });
      }
      const budget = await loadCreditBudget();
      if (budget.remaining != null && budget.remaining < COST_PER_LOOKUP) {
        return res.status(200).json({
          ok: false,
          skipped: true,
          reason: "Monthly credit budget is nearly exhausted — refresh skipped this cycle.",
          remaining: budget.remaining,
        });
      }
      clearCachedGrade({ cardId, grader, grade });
      const result = await soldCompsGrade({ fields: fields || {}, grader, grade, fetchImpl: fetch });
      const cached = readCachedGrade({ cardId, grader, grade });
      return res.status(200).json({
        ok: true,
        result,
        priceDate: result.newest_sale || cached.fetchedAt || null,
        creditsCharged: result.credits_charged || 0,
        remaining: Math.max(0, budget.remaining - (result.credits_charged || 0)),
      });
    }

    if (action === "export") {
      const run = body.run || {};
      const csv = exportShortlistCsv(run);
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", 'attachment; filename="send-to-grade-shortlist.csv"');
      return res.status(200).send(csv);
    }

    return res.status(400).json({ ok: false, error: `Unknown action: ${action}` });
  } catch (err) {
    console.error("[card-brain/graded-finder]", err?.message);
    return res.status(500).json({ ok: false, error: "Graded finder could not complete." });
  }
}

// GET /api/card-brain — owner-authenticated dashboard data for the CARD BRAIN page.
// Private per signed-in owner. Never downloads anything, never lists/posts/buys/sets a price.

import type { NextApiRequest, NextApiResponse } from "next";

const { requireSession } = require("../../../lib/requireSession");
const { enforceTenantRateLimit } = require("../../../lib/rateLimit");
const { createBrainStore, MIGRATION_FILE, MIGRATION_MESSAGE } = require("../../../lib/cardBrain/store");
const { createIntelStore } = require("../../../lib/cardIntel/store");
const { getPictureMemoryStatus, getSetupPlan, buildSetupCommand } = require("../../../lib/cardBrain/pictureMemory");
const { computeConfidenceCalibration, evaluateConfidencePolicy } = require("../../../lib/cardBrain/confidence");
const { collectTrackedCards, mergeDailyPriceRows, analyzeCardPriceHistory } = require("../../../lib/cardBrain/priceMemory");
const { summarizeResultMemory, generateBuyingRuleSuggestions } = require("../../../lib/cardBrain/resultMemory");
const { buildReportCard } = require("../../../lib/cardBrain/reportCard");
const { shouldCheckNewSets } = require("../../../lib/cardBrain/newSets");
const { emptySoldSlot } = require("../../../lib/cardIntel/priceCheck");
const vaultLib = require("../../../lib/cardVault");

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireSession(req, res);
  if (!session) return undefined;
  if (!enforceTenantRateLimit(session, res, "card-brain-get", { max: 60 })) return undefined;

  res.setHeader("Cache-Control", "private, no-store, max-age=0");

  try {
    const brainStore = createBrainStore({ userId: session.userId, accessToken: session.accessToken });
    const intelStore = createIntelStore({ userId: session.userId, accessToken: session.accessToken });

    const [
      pictureStatus,
      setupPlan,
      corrOut,
      policyOut,
      watchOut,
      priceOut,
      resultsOut,
      savedSugOut,
      evalRunsOut,
      setCheckOut,
      rulesOut,
      offersOut,
    ] = await Promise.all([
      getPictureMemoryStatus(),
      getSetupPlan({ deleteImages: true }).catch(() => null),
      brainStore.listCorrections(),
      brainStore.getConfidencePolicy(),
      brainStore.listWatchlist(),
      brainStore.listPriceHistory(),
      brainStore.listResults(),
      brainStore.listRuleSuggestions(),
      brainStore.listEvalRuns(),
      brainStore.getSetCheck(),
      intelStore.getRules().catch(() => ({ rules: {} })),
      intelStore.listOffers().catch(() => ({ offers: [] })),
    ]);

    let vaultCards: any[] = [];
    try {
      const vault = vaultLib.createVault({ userId: session.userId, accessToken: session.accessToken });
      vaultCards = (await vaultLib.listCards(vault)) || [];
    } catch {
      vaultCards = [];
    }

    const corrections = corrOut.corrections || [];
    const calibration = computeConfidenceCalibration(corrections);
    const policyEval = evaluateConfidencePolicy({
      currentPolicy: policyOut.policy,
      calibration,
      ownerApprovedLoosen: false,
    });

    const results = resultsOut.results || [];
    const resultSummary = summarizeResultMemory(results);
    const liveSuggestions = generateBuyingRuleSuggestions(results, rulesOut.rules || {});

    const savedSuggestions = savedSugOut.suggestions || [];
    const savedByRule = new Map(savedSuggestions.map((s: any) => [s.rule_key, s]));
    const mergedSuggestions = [
      ...savedSuggestions,
      ...liveSuggestions.suggestions.filter((s: any) => !savedByRule.has(s.ruleKey)),
    ];

    const trackedCards = collectTrackedCards({
      vaultCards,
      openOffers: offersOut.offers || [],
      watchlist: watchOut.watchlist || [],
    });
    const mergedPrices = mergeDailyPriceRows({ brainPriceHistory: priceOut.rows || [] });
    const rowsByCard = new Map<string, any[]>();
    for (const row of mergedPrices) {
      if (!rowsByCard.has(row.card_key)) rowsByCard.set(row.card_key, []);
      rowsByCard.get(row.card_key)!.push(row);
    }
    const priceCards = trackedCards.slice(0, 60).map((card: any) => ({
      ...card,
      history: analyzeCardPriceHistory(rowsByCard.get(card.cardKey) || []),
    }));

    // Never send file paths or env values to the browser.
    const { dir: _dir, ...pictureStatusSafe } = pictureStatus;
    const reportCard = buildReportCard({
      corrections,
      pictureStatus: pictureStatusSafe,
      resultSummary,
      suggestions: mergedSuggestions,
      evalRuns: evalRunsOut.evalRuns || [],
    });

    const setCheck = setCheckOut.setCheck || null;
    const migrationRequired = Boolean(corrOut.migrationRequired);

    return res.status(200).json({
      ok: true,
      migrationRequired,
      migrationFile: MIGRATION_FILE,
      migrationMessage: migrationRequired ? MIGRATION_MESSAGE : null,
      pictureMemory: {
        ...pictureStatusSafe,
        setupPlan,
        approveCommand: buildSetupCommand({ deleteImages: true }),
      },
      reportCard,
      confidence: {
        calibration,
        policy: policyEval.policy,
        pendingLoosen: policyEval.pendingLoosen || policyOut.pendingLoosen || null,
        tightened: policyEval.tightened,
        tightenReasons: policyEval.tightenReasons,
      },
      corrections: corrections.slice(0, 50).map((c: any) => ({
        id: c.id,
        cardId: c.card_id,
        wasRight: c.was_right,
        readerUsed: c.reader_used,
        initialConfidence: c.initial_confidence,
        setAgeBucket: c.set_age_bucket,
        finish: c.finish,
        photoQuality: c.photo_quality,
        readSnapshot: c.read_snapshot,
        confirmedSnapshot: c.confirmed_snapshot,
        wrongFields: c.wrong_fields || [],
        split: c.split,
        createdAt: c.created_at,
      })),
      priceMemory: {
        trackedCount: trackedCards.length,
        watchlist: watchOut.watchlist || [],
        cards: priceCards,
        jumpedCards: priceCards.filter((c: any) => c.history.jumpFlag),
        soldSlot: emptySoldSlot(),
      },
      resultMemory: {
        summary: resultSummary,
        suggestions: mergedSuggestions,
        waitingForMoreSales: liveSuggestions.waitingForMoreSales,
        soldSlot: emptySoldSlot(),
      },
      newSets: {
        lastCheckedAt: setCheck?.checked_at || null,
        dueForWeeklyCheck: shouldCheckNewSets(setCheck?.checked_at),
        newSets: setCheck?.new_sets || [],
        approveCommand: (setCheck?.new_sets || []).length
          ? buildSetupCommand({ deleteImages: true, onlySets: (setCheck.new_sets || []).map((s: any) => s.id) })
          : null,
      },
      evalRuns: (evalRunsOut.evalRuns || []).slice(0, 10),
      soldSlot: emptySoldSlot(),
    });
  } catch (err: any) {
    console.error("[card-brain] GET failed:", err?.message);
    return res.status(500).json({ ok: false, error: "Could not load Card Brain right now." });
  }
}

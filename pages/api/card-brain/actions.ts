// POST /api/card-brain/actions
// Explicit owner actions for CARD BRAIN:
// - approve_loosen: owner explicitly taps Yes to loosen a previously auto-tightened confidence policy
// - approve_rule_suggestion / dismiss_rule_suggestion: owner taps Yes or Dismiss on a >=10-sale rule suggestion
// - add_watchlist / remove_watchlist: manage daily price watch list
// - plan_archive_days / read_archive_day: plan or read already-downloaded TCGCSV archive days
// - check_new_sets: weekly check of free TCGdex catalog for new English sets (downloads no images)
// - sync_own_sales: match bought Buy Offers against owner's own real eBay sales via lib/ownSoldHistory.js
// - grade_hint_photo: photo check ONLY (centering, glare, blur, corner wear — never predicts a grade)
//
// HARD RULE: Nothing here lists, posts, buys, sets a price, or downloads models/images.

import type { NextApiRequest, NextApiResponse } from "next";

const { requireSession } = require("../../../lib/requireSession");
const { enforceTenantRateLimit } = require("../../../lib/rateLimit");
const { createBrainStore } = require("../../../lib/cardBrain/store");
const { createIntelStore } = require("../../../lib/cardIntel/store");
const { getPictureMemoryStatus } = require("../../../lib/cardBrain/pictureMemory");
const { computeConfidenceCalibration, evaluateConfidencePolicy } = require("../../../lib/cardBrain/confidence");
const { planTcgcsvArchiveDays, readLocalArchiveDay, collectTrackedCards } = require("../../../lib/cardBrain/priceMemory");
const { matchOffersToOwnEbaySales, generateBuyingRuleSuggestions, applyApprovedRuleSuggestion } = require("../../../lib/cardBrain/resultMemory");
const { checkForNewSets } = require("../../../lib/cardBrain/newSets");
const { checkCardPhotoGradeHint } = require("../../../lib/cardBrain/gradeHint");
const { ownSales } = require("../../../lib/ownSoldHistory");

export const config = { api: { bodyParser: { sizeLimit: "12mb" } }, maxDuration: 60 };

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireSession(req, res);
  if (!session) return undefined;
  if (!enforceTenantRateLimit(session, res, "card-brain-actions", { max: 30 })) return undefined;

  res.setHeader("Cache-Control", "private, no-store, max-age=0");
  const body = req.body || {};
  const action = String(body.action || "").trim();
  const brainStore = createBrainStore({ userId: session.userId, accessToken: session.accessToken });
  const intelStore = createIntelStore({ userId: session.userId, accessToken: session.accessToken });

  try {
    if (action === "approve_loosen") {
      if (body.ownerApproved !== true) {
        return res.status(400).json({ ok: false, error: "Explicit owner confirmation is required to loosen confidence checks." });
      }
      const [{ corrections }, { policy: currentPolicy }] = await Promise.all([
        brainStore.listCorrections(),
        brainStore.getConfidencePolicy(),
      ]);
      const calibration = computeConfidenceCalibration(corrections);
      const next = evaluateConfidencePolicy({ currentPolicy, calibration, ownerApprovedLoosen: true });
      await brainStore.saveConfidencePolicy({ policy: next.policy, pendingLoosen: null });
      return res.status(200).json({ ok: true, policy: next.policy, loosened: next.loosened });
    }

    if (action === "approve_rule_suggestion") {
      const suggestion = body.suggestion;
      if (!suggestion || body.ownerApproved !== true) {
        return res.status(400).json({ ok: false, error: "Tap Yes to approve a buying rule suggestion." });
      }
      // Save suggestion first if it was generated live and has no id yet
      let target = suggestion;
      if (!target.id) {
        const saved = await brainStore.saveRuleSuggestion(target);
        target = saved.suggestion;
      }
      const applied = await applyApprovedRuleSuggestion({
        suggestion: target,
        approvedByOwner: true,
        intelStore,
        brainStore,
      });
      return res.status(200).json({ ok: true, applied });
    }

    if (action === "dismiss_rule_suggestion") {
      const id = String(body.id || "").trim();
      if (!id) return res.status(400).json({ ok: false, error: "Suggestion id is required." });
      const out = await brainStore.updateRuleSuggestionStatus(id, "dismissed");
      return res.status(200).json({ ok: true, suggestion: out.suggestion });
    }

    if (action === "add_watchlist") {
      const item = await brainStore.addWatchlistItem({
        cardKey: body.cardKey || `${body.name || "card"}:${body.setName || ""}:${body.cardNumber || ""}`,
        productId: body.productId ? Number(body.productId) : null,
        subTypeName: body.subTypeName || null,
        name: body.name,
        setName: body.setName || null,
        cardNumber: body.cardNumber || null,
      });
      return res.status(201).json({ ok: true, item: item.item });
    }

    if (action === "remove_watchlist") {
      const cardKey = String(body.cardKey || "").trim();
      if (!cardKey) return res.status(400).json({ ok: false, error: "cardKey is required." });
      await brainStore.removeWatchlistItem(cardKey);
      return res.status(200).json({ ok: true, removed: true });
    }

    if (action === "plan_archive_days") {
      const plan = planTcgcsvArchiveDays({ dates: body.dates || [] });
      return res.status(plan.ok ? 200 : 400).json(plan);
    }

    if (action === "read_archive_day") {
      const date = String(body.date || "").trim();
      const [watchOut, offersOut] = await Promise.all([brainStore.listWatchlist(), intelStore.listOffers().catch(() => ({ offers: [] }))]);
      const trackedCards = collectTrackedCards({ openOffers: offersOut.offers || [], watchlist: watchOut.watchlist || [] });
      const parsed = readLocalArchiveDay({ date, trackedCards });
      if (parsed.ok && parsed.records.length) {
        await brainStore.upsertPriceHistory(parsed.records);
      }
      return res.status(200).json(parsed);
    }

    if (action === "check_new_sets") {
      const pictureStatus = await getPictureMemoryStatus();
      const prev = await brainStore.getSetCheck();
      const known = [...new Set([...(pictureStatus.sets || []), ...(prev.setCheck?.known_set_ids || [])])];
      const check = await checkForNewSets({ knownSetIds: known });
      await brainStore.saveSetCheck({
        checkedAt: check.checkedAt,
        knownSetIds: known,
        newSets: check.newSets,
        approvedSetIds: prev.setCheck?.approved_set_ids || [],
      });
      return res.status(200).json(check);
    }

    if (action === "sync_own_sales") {
      const tenantId = session.tenantId || session.userId;
      const [offersOut, rulesOut] = await Promise.all([
        intelStore.listOffers().catch(() => ({ offers: [] })),
        intelStore.getRules().catch(() => ({ rules: {} })),
      ]);
      const salesList = await ownSales(tenantId);
      const matched = matchOffersToOwnEbaySales({ offers: offersOut.offers || [], ownSalesList: salesList });
      for (const row of matched) {
        await brainStore.saveResult(row);
      }
      const { results } = await brainStore.listResults();
      const generated = generateBuyingRuleSuggestions(results, rulesOut.rules || {});
      return res.status(200).json({ ok: true, matchedCount: matched.length, generated });
    }

    if (action === "grade_hint_photo") {
      const raw = String(body.imageBase64 || "").trim();
      if (!raw) return res.status(400).json({ ok: false, error: "Choose a card photo first." });
      const bytes = Buffer.from(raw.includes(",") ? raw.split(",")[1] : raw, "base64");
      if (!bytes.length || bytes.length > 10 * 1024 * 1024) {
        return res.status(400).json({ ok: false, error: "Photo is empty or larger than 10 MB." });
      }
      const hint = await checkCardPhotoGradeHint(bytes);
      return res.status(200).json({ ok: true, gradeHint: hint });
    }

    return res.status(400).json({ ok: false, error: `Unknown Card Brain action: ${action}` });
  } catch (err: any) {
    const msg = String(err?.message || "Card Brain action could not be completed.");
    const status = /required|at least 10|tap Yes|Invalid|Unsupported/i.test(msg) ? 400 : 500;
    return res.status(status).json({ ok: false, error: msg });
  }
}

// GET / POST / PATCH / DELETE /api/card-intel/buy-offers
// Owner-authenticated Buy Offer collections. Kept strictly separate from card_vault
// until the owner explicitly taps "I bought it" (action: "bought"), which allocates
// real purchase cost proportionally across cards and adds them to card_vault.

import type { NextApiRequest, NextApiResponse } from "next";

const { requireSession } = require("../../../lib/requireSession");
const { enforceTenantRateLimit } = require("../../../lib/rateLimit");
const { createIntelStore } = require("../../../lib/cardIntel/store");
const { createVault, addCard } = require("../../../lib/cardVault");
const { emptyCardFields } = require("../../../lib/cardFields");
const {
  evaluateBuyOffer,
  buildSellerOfferSheet,
  buildPrivateOfferSnapshot,
  allocatePurchaseCost,
  comparePlanVsActual,
} = require("../../../lib/cardIntel/buyOffer");

export const config = { api: { bodyParser: { sizeLimit: "16mb" } }, maxDuration: 60 };

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (!["GET", "POST", "PATCH", "DELETE"].includes(req.method || "")) {
    res.setHeader("Allow", "GET, POST, PATCH, DELETE");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireSession(req, res);
  if (!session) return undefined;
  if (!enforceTenantRateLimit(session, res, "card-intel-buy-offers", { max: req.method === "GET" ? 60 : 30 })) return undefined;

  res.setHeader("Cache-Control", "private, no-store, max-age=0");
  const store = createIntelStore({ userId: session.userId, accessToken: session.accessToken });

  try {
    if (req.method === "GET") {
      const id = typeof req.query.id === "string" && req.query.id.trim() ? req.query.id.trim() : null;
      if (id) {
        const out = await store.getOffer(id);
        if (!out.migrationRequired && !out.offer) {
          return res.status(404).json({ ok: false, error: "Buy offer collection not found." });
        }
        return res.status(200).json({
          ok: true,
          migrationRequired: Boolean(out.migrationRequired),
          migrationMessage: out.message || null,
          offer: out.offer,
        });
      }
      const out = await store.listOffers();
      return res.status(200).json({
        ok: true,
        migrationRequired: Boolean(out.migrationRequired),
        migrationMessage: out.message || null,
        offers: out.offers || [],
      });
    }

    if (req.method === "DELETE") {
      const id = String(req.query.id || req.body?.id || "").trim();
      if (!id) return res.status(400).json({ ok: false, error: "Offer id is required." });
      const out = await store.deleteOffer(id);
      if (out.notFound) return res.status(404).json({ ok: false, error: "Offer not found." });
      return res.status(200).json({
        ok: true,
        migrationRequired: Boolean(out.migrationRequired),
        migrationMessage: out.message || null,
      });
    }

    const body = req.body || {};

    // Special POST action: "I bought it" -> spread actualPaidCents proportionally & copy into owner's card_vault.
    if (req.method === "POST" && body.action === "bought") {
      const actualPaidCents = Math.round(Number(body.actualPaidCents));
      if (!Number.isFinite(actualPaidCents) || actualPaidCents < 0) {
        return res.status(400).json({ ok: false, error: "Enter what you actually paid (0 or more)." });
      }
      const items = Array.isArray(body.items) ? body.items : [];
      if (!items.length) {
        return res.status(400).json({ ok: false, error: "Add at least one card before recording a purchase." });
      }
      const rules = body.rules && typeof body.rules === "object" ? body.rules : {};
      const evaluation = evaluateBuyOffer({ items, rules, sellerAskingCents: body.sellerAskingCents ?? null });
      const allocations = allocatePurchaseCost(evaluation.cards, actualPaidCents);
      const boughtAt = new Date().toISOString();
      const offerId = String(body.id || `offer-${Date.now()}`);

      // Add each bought card to the owner's Card Vault with its allocated real cost basis (never copies a sale price).
      let vaultSavedCount = 0;
      let vaultError: string | null = null;
      try {
        const vault = createVault({ userId: session.userId, accessToken: session.accessToken });
        for (let i = 0; i < evaluation.cards.length; i++) {
          const row = evaluation.cards[i];
          const alloc = allocations[i];
          const item = row.item;
          await addCard(vault, {
            location: `Bought: ${String(body.title || "Collection").slice(0, 60)}`,
            onHand: row.quantity,
            listed: 0,
            fields: {
              ...emptyCardFields(),
              cardGame: "Pokémon",
              player: item.name || null,
              set: item.set || null,
              cardNumber: item.number || null,
              rarity: item.rarity || null,
              variant: item.version || null,
              graded: Boolean(item.graded),
              gradingCompany: item.slab?.company || null,
              grade: item.slab?.grade || null,
              certificationNumber: item.slab?.certNumber || null,
              conditionNotes: row.conditionLabel,
              identificationStatus: item.confirmed ? "confirmed" : "needs_review",
              acquisition: {
                buyOfferId: offerId,
                boughtAt,
                costBasisTotalCents: alloc.allocatedTotalCents,
                costBasisPerCardCents: alloc.allocatedPerCardCents,
                plannedNetSaleTotalCents: alloc.plannedNetSaleTotalCents,
              },
            },
          });
          vaultSavedCount++;
        }
      } catch (err: any) {
        vaultError = err?.message || "Could not add cards to vault right now.";
      }

      const sellerSheet = buildSellerOfferSheet(evaluation, { title: body.title, validDays: body.validDays });
      const privateSnapshot = buildPrivateOfferSnapshot(evaluation, { title: body.title, rules });

      let dbResult: any = { migrationRequired: false, offer: null };
      if (body.id) {
        dbResult = await store.updateOffer(body.id, {
          status: "bought",
          actualPaidCents,
          boughtAt,
          items,
          rulesSnapshot: rules,
          privateSnapshot,
          sellerSheet,
        });
      }

      const planVsActual = comparePlanVsActual({
        plannedNetProceedsCents: evaluation.expectedNetProceedsCents,
        actualPaidCents,
        realizedSales: Array.isArray(body.realizedSales) ? body.realizedSales : [],
      });

      return res.status(200).json({
        ok: true,
        boughtAt,
        actualPaidCents,
        allocations,
        vaultSavedCount,
        vaultError,
        planVsActual,
        migrationRequired: Boolean(dbResult.migrationRequired),
        migrationMessage: dbResult.message || null,
        offer: dbResult.offer || null,
      });
    }

    // Special POST action: record realized sale(s) to compare plan vs actual
    if (req.method === "POST" && body.action === "record_sale") {
      const id = String(body.id || "").trim();
      const realizedSales = Array.isArray(body.realizedSales) ? body.realizedSales : [];
      const actualPaidCents = Math.max(0, Math.round(Number(body.actualPaidCents || 0)));
      const plannedNetProceedsCents = Math.max(0, Math.round(Number(body.plannedNetProceedsCents || 0)));
      let dbResult: any = { migrationRequired: false, offer: null };
      if (id) {
        dbResult = await store.updateOffer(id, { realizedSales });
      }
      const planVsActual = comparePlanVsActual({
        plannedNetProceedsCents,
        actualPaidCents,
        realizedSales,
      });
      return res.status(200).json({
        ok: true,
        planVsActual,
        migrationRequired: Boolean(dbResult.migrationRequired),
        migrationMessage: dbResult.message || null,
        offer: dbResult.offer || null,
      });
    }

    // Create or update draft collection
    if (req.method === "POST") {
      const out = await store.createOffer({
        id: body.id,
        title: body.title || "Untitled collection",
        status: body.status || "draft",
        sellerAskingCents: body.sellerAskingCents ?? null,
        validDays: body.validDays ?? 3,
        items: Array.isArray(body.items) ? body.items : [],
        intakeBatches: Array.isArray(body.intakeBatches) ? body.intakeBatches : [],
        rulesSnapshot: body.rulesSnapshot || {},
        privateSnapshot: body.privateSnapshot || null,
        sellerSheet: body.sellerSheet || null,
      });
      return res.status(out.migrationRequired ? 200 : 201).json({
        ok: true,
        migrationRequired: Boolean(out.migrationRequired),
        migrationMessage: out.message || null,
        offer: out.offer || null,
      });
    }

    // PATCH existing offer
    const id = String(body.id || req.query.id || "").trim();
    if (!id) return res.status(400).json({ ok: false, error: "Offer id is required." });
    const out = await store.updateOffer(id, {
      title: body.title,
      status: body.status,
      sellerAskingCents: body.sellerAskingCents,
      actualPaidCents: body.actualPaidCents,
      validDays: body.validDays,
      items: body.items,
      intakeBatches: body.intakeBatches,
      rulesSnapshot: body.rulesSnapshot,
      privateSnapshot: body.privateSnapshot,
      sellerSheet: body.sellerSheet,
      realizedSales: body.realizedSales,
      boughtAt: body.boughtAt,
    });
    if (out.notFound) return res.status(404).json({ ok: false, error: "Buy offer collection not found." });
    return res.status(200).json({
      ok: true,
      migrationRequired: Boolean(out.migrationRequired),
      migrationMessage: out.message || null,
      offer: out.offer || null,
    });
  } catch (err: any) {
    console.error("[card-intel/buy-offers] failed:", err?.message);
    return res.status(500).json({ ok: false, error: "Could not save that buy offer right now." });
  }
}

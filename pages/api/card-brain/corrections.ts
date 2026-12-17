// POST / PATCH / DELETE /api/card-brain/corrections
// Manage the signed-in owner's confirmed correction memories.
// - POST: record an owner-confirmed fix (strictly rejects unconfirmed AI answers)
// - PATCH: undo one wrong tap (`{ id, action: "undo" }`)
// - DELETE: permanently remove one memory (`?id=...`)

import type { NextApiRequest, NextApiResponse } from "next";

const { requireSession } = require("../../../lib/requireSession");
const { enforceTenantRateLimit } = require("../../../lib/rateLimit");
const { createBrainStore } = require("../../../lib/cardBrain/store");
const { recordOwnerConfirmation } = require("../../../lib/cardBrain/corrections");
const { computeConfidenceCalibration, evaluateConfidencePolicy } = require("../../../lib/cardBrain/confidence");

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (!["POST", "PATCH", "DELETE"].includes(req.method || "")) {
    res.setHeader("Allow", "POST, PATCH, DELETE");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireSession(req, res);
  if (!session) return undefined;
  if (!enforceTenantRateLimit(session, res, "card-brain-corrections", { max: 60 })) return undefined;

  res.setHeader("Cache-Control", "private, no-store, max-age=0");
  const store = createBrainStore({ userId: session.userId, accessToken: session.accessToken });

  try {
    if (req.method === "POST") {
      const body = req.body || {};
      const saved = await recordOwnerConfirmation({
        store,
        confirmedByOwner: body.confirmedByOwner === true,
        source: body.source || "owner_confirmed",
        cardId: body.cardId || null,
        catalogId: body.catalogId || null,
        readSnapshot: body.readSnapshot || {},
        confirmedSnapshot: body.confirmedSnapshot || {},
        readerUsed: body.readerUsed || null,
        initialConfidence: body.initialConfidence || null,
        crop: body.crop || {},
        flags: body.flags || [],
        photoFingerprint: body.photoFingerprint || null,
        photoSha256: body.photoSha256 || null,
      });

      const [{ corrections }, { policy: currentPolicy }] = await Promise.all([
        store.listCorrections(),
        store.getConfidencePolicy(),
      ]);
      const calibration = computeConfidenceCalibration(corrections);
      const next = evaluateConfidencePolicy({ currentPolicy, calibration, ownerApprovedLoosen: false });
      if (next.tightened || next.loosenBlocked) {
        await store.saveConfidencePolicy({ policy: next.policy, pendingLoosen: next.pendingLoosen });
      }
      return res.status(201).json({ ok: true, correction: saved.correction, migrationRequired: Boolean(saved.migrationRequired) });
    }

    if (req.method === "PATCH") {
      const id = String(req.body?.id || req.query.id || "").trim();
      if (!id) return res.status(400).json({ ok: false, error: "Correction id is required." });
      const out = await store.undoCorrection(id);
      if (out.notFound) return res.status(404).json({ ok: false, error: "Correction memory not found." });
      return res.status(200).json({ ok: true, correction: out.correction, undone: true });
    }

    const id = String(req.query.id || req.body?.id || "").trim();
    if (!id) return res.status(400).json({ ok: false, error: "Correction id is required." });
    const out = await store.deleteCorrection(id);
    if (out.notFound) return res.status(404).json({ ok: false, error: "Correction memory not found." });
    return res.status(200).json({ ok: true, deleted: true });
  } catch (err: any) {
    const msg = String(err?.message || "Could not update correction memory.");
    const status = /owner|required|never become/i.test(msg) ? 400 : 500;
    return res.status(status).json({ ok: false, error: msg });
  }
}

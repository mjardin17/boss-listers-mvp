// GET / PUT /api/card-intel/rules
// Owner-scoped buying rules, condition percents, and grading fees.
// Every value starts blank until the owner explicitly types it.

import type { NextApiRequest, NextApiResponse } from "next";

const { requireSession } = require("../../../lib/requireSession");
const { enforceTenantRateLimit } = require("../../../lib/rateLimit");
const { createIntelStore } = require("../../../lib/cardIntel/store");

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "GET" && req.method !== "PUT") {
    res.setHeader("Allow", "GET, PUT");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireSession(req, res);
  if (!session) return undefined;
  if (!enforceTenantRateLimit(session, res, "card-intel-rules", { max: req.method === "PUT" ? 20 : 60 })) return undefined;

  res.setHeader("Cache-Control", "private, no-store, max-age=0");
  const store = createIntelStore({ userId: session.userId, accessToken: session.accessToken });

  try {
    if (req.method === "GET") {
      const data = await store.getRules();
      return res.status(200).json({
        ok: true,
        migrationRequired: Boolean(data.migrationRequired),
        migrationMessage: data.message || null,
        rules: data.rules || {},
        gradingFees: data.gradingFees || {},
      });
    }

    const body = req.body || {};
    const rules = body.rules && typeof body.rules === "object" && !Array.isArray(body.rules) ? body.rules : {};
    const gradingFees = body.gradingFees && typeof body.gradingFees === "object" && !Array.isArray(body.gradingFees) ? body.gradingFees : {};
    const saved = await store.saveRules({ rules, gradingFees });
    return res.status(200).json({
      ok: true,
      migrationRequired: Boolean(saved.migrationRequired),
      migrationMessage: saved.message || null,
      rules,
      gradingFees,
    });
  } catch (err: any) {
    console.error("[card-intel/rules] failed:", err?.message);
    return res.status(500).json({ ok: false, error: "Could not save your rules right now." });
  }
}

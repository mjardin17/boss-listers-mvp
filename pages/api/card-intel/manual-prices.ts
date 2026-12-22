// GET / POST /api/card-intel/manual-prices
// Owner-typed raw/graded prices and PSA/grader population entries.
// Every manual entry MUST carry a source link and a YYYY-MM-DD date.

import type { NextApiRequest, NextApiResponse } from "next";

const { requireSession } = require("../../../lib/requireSession");
const { enforceTenantRateLimit } = require("../../../lib/rateLimit");
const { createIntelStore } = require("../../../lib/cardIntel/store");
const { toCents } = require("../../../lib/cardIntel/money");
const { normalizeCompany, normalizeGrade } = require("../../../lib/cardIntel/slab");

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "GET" && req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireSession(req, res);
  if (!session) return undefined;
  if (!enforceTenantRateLimit(session, res, "card-intel-manual-prices", { max: req.method === "POST" ? 30 : 60 })) return undefined;

  res.setHeader("Cache-Control", "private, no-store, max-age=0");
  const store = createIntelStore({ userId: session.userId, accessToken: session.accessToken });

  try {
    if (req.method === "GET") {
      const cardKey = typeof req.query.cardKey === "string" && req.query.cardKey.trim() ? req.query.cardKey.trim() : null;
      const out = await store.listManualPrices(cardKey);
      return res.status(200).json({
        ok: true,
        migrationRequired: Boolean(out.migrationRequired),
        migrationMessage: out.message || null,
        manualPrices: out.manualPrices || [],
      });
    }

    const body = req.body || {};
    const cardKey = String(body.cardKey || "").trim();
    const priceKind = ["typed", "graded", "population"].includes(body.priceKind) ? body.priceKind : "typed";
    const sourceLink = String(body.sourceLink || "").trim();
    const sourceDate = String(body.sourceDate || "").trim();
    if (!cardKey) return res.status(400).json({ ok: false, error: "Card key is required." });
    if (!/^https?:\/\/\S+/i.test(sourceLink)) return res.status(400).json({ ok: false, error: "A valid http(s) source link is required." });
    if (!/^\d{4}-\d{2}-\d{2}$/.test(sourceDate)) return res.status(400).json({ ok: false, error: "Source date must be YYYY-MM-DD." });

    const cents = body.cents != null ? Math.round(Number(body.cents)) : toCents(body.price);
    const population = body.population != null && body.population !== "" ? Number(body.population) : null;
    if (priceKind !== "population" && (cents == null || cents <= 0)) {
      return res.status(400).json({ ok: false, error: "Price must be greater than $0." });
    }
    if (priceKind === "population" && (population === null || !Number.isInteger(population) || population < 0)) {
      return res.status(400).json({ ok: false, error: "Population must be a whole number of 0 or more." });
    }

    const entry = {
      cardKey,
      priceKind,
      company: body.company ? normalizeCompany(body.company) : null,
      grade: body.grade ? normalizeGrade(body.grade) : null,
      label: typeof body.label === "string" && body.label.trim() ? body.label.trim().slice(0, 60) : null,
      cents: cents != null && cents > 0 ? cents : null,
      currency: body.currency === "EUR" ? "EUR" : "USD",
      population: Number.isInteger(population) ? population : null,
      sourceLink,
      sourceDate,
      notes: typeof body.notes === "string" ? body.notes.trim().slice(0, 200) : null,
    };

    const saved = await store.saveManualPrice(entry);
    return res.status(saved.migrationRequired ? 200 : 201).json({
      ok: true,
      migrationRequired: Boolean(saved.migrationRequired),
      migrationMessage: saved.message || null,
      manualPrice: saved.manualPrice || entry,
    });
  } catch (err: any) {
    console.error("[card-intel/manual-prices] failed:", err?.message);
    return res.status(500).json({ ok: false, error: "Could not save that manual price right now." });
  }
}

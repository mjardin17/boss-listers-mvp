// GET / POST /api/card-intel/pull-rates
// Lists bundled (owner-private) + owner-entered sourced pull rates, and lets the owner
// add a new community-tested pull rate with required source URL, packs counted, and date.

import type { NextApiRequest, NextApiResponse } from "next";

const { requireSession } = require("../../../lib/requireSession");
const { enforceTenantRateLimit } = require("../../../lib/rateLimit");
const { loadBundledPullRates, validatePullRateEntry } = require("../../../lib/cardIntel/pullRates");
const { createIntelStore } = require("../../../lib/cardIntel/store");

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "GET" && req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireSession(req, res);
  if (!session) return undefined;
  if (!enforceTenantRateLimit(session, res, "card-intel-pull-rates", { max: req.method === "POST" ? 15 : 60 })) return undefined;

  res.setHeader("Cache-Control", "private, no-store, max-age=0");
  const store = createIntelStore({ userId: session.userId, accessToken: session.accessToken });

  try {
    if (req.method === "GET") {
      const bundled = loadBundledPullRates({ includePrivateOwnerOnly: true });
      const ownerRes = await store.listPullRates();
      return res.status(200).json({
        ok: true,
        migrationRequired: Boolean(ownerRes.migrationRequired),
        migrationMessage: ownerRes.message || null,
        bundled,
        ownerPullRates: ownerRes.pullRates || [],
      });
    }

    const validated = validatePullRateEntry(req.body || {});
    const saved = await store.savePullRate(validated);
    if (saved.migrationRequired) {
      return res.status(200).json({
        ok: true,
        savedLocallyOnly: true,
        migrationRequired: true,
        migrationMessage: saved.message,
        pullRate: validated,
      });
    }
    return res.status(201).json({ ok: true, migrationRequired: false, pullRate: validated });
  } catch (err: any) {
    return res.status(400).json({ ok: false, error: err?.message || "Invalid pull rate entry." });
  }
}

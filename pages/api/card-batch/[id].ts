// PATCH -> one change the owner made while reviewing a scanned card. Never lists or posts.
import type { NextApiRequest, NextApiResponse } from "next";
import { batchDeps, failure, forPage } from "../../../lib/cardBatch/server";

const { requireSession } = require("../../../lib/requireSession");
const { enforceTenantRateLimit } = require("../../../lib/rateLimit");
const { reviewCard } = require("../../../lib/cardBatch/service");

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "PATCH") {
    res.setHeader("Allow", "PATCH");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireSession(req, res);
  if (!session) return undefined;
  if (!enforceTenantRateLimit(session, res, "card-batch-review", { max: 120 })) return undefined;
  try {
    const deps = batchDeps(session);
    const card = await reviewCard({ cardId: req.query.id, patch: req.body && typeof req.body === "object" ? req.body : {}, deps });
    return res.status(200).json({ ok: true, card: await forPage(deps.vault, card) });
  } catch (error) {
    const { status, message } = failure(error, "That change was not saved.");
    if (status === 500) console.error("[card-batch] review failed:", (error as Error)?.message);
    return res.status(status).json({ ok: false, error: message });
  }
}

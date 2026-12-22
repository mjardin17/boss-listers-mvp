// POST { cardIds } -> reads saved crops with free photo readers and looks them up in free catalogs
import type { NextApiRequest, NextApiResponse } from "next";
import { batchDeps, failure, forPage } from "../../../lib/cardBatch/server";

const { requireSession } = require("../../../lib/requireSession");
const { enforceTenantRateLimit } = require("../../../lib/rateLimit");
const { identifyCards } = require("../../../lib/cardBatch/service");

export const config = { maxDuration: 300 };

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireSession(req, res);
  if (!session) return undefined;
  if (!enforceTenantRateLimit(session, res, "card-batch-identify", { max: 10 })) return undefined;
  try {
    const deps = batchDeps(session);
    const cards = await identifyCards({ cardIds: req.body?.cardIds, deps });
    return res.status(200).json({ ok: true, cards: await Promise.all(cards.map((card: any) => forPage(deps.vault, card))) });
  } catch (error) {
    const { status, message } = failure(error, "The cards could not be identified. They are safe in your vault; try again.");
    if (status === 500) console.error("[card-batch] identify failed:", (error as Error)?.message);
    return res.status(status).json({ ok: false, error: message });
  }
}

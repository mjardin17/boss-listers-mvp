// POST {} -> walks waiting items forward a few stages (free models only unless the Lounge allows paid).
// Also the manual crank: kicks the self-running drain worker so queued items keep moving.
import type { NextApiRequest, NextApiResponse } from "next";
import { listItems } from "../../../lib/intake/store";
import { runQueue, scheduleWorker, drainAllQueues } from "../../../lib/intake/pipeline";
import { depsForIntake } from "../../../lib/intake/server";

const { requireSession } = require("../../../lib/requireSession");
const { enforceTenantRateLimit } = require("../../../lib/rateLimit");

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireSession(req, res);
  if (!session) return;
  if (!enforceTenantRateLimit(session, res, "intake-run", { max: 30 })) return;
  const waiting = listItems(session.tenantId).filter((i) => i.status === "queued").map((i) => i.id);
  await runQueue(session.tenantId, waiting, await depsForIntake());
  scheduleWorker();
  void drainAllQueues();
  return res.status(200).json({ ok: true, items: listItems(session.tenantId) });
}

// pages/api/assistant/settings.ts
// POST { waitHours } → the owner changes how long a buyer may wait before the
// assistant says so. It is 12 hours until they change it.
//
// Owner only. This only changes the assistant's own settings.

import type { NextApiRequest, NextApiResponse } from "next";
import { fail, ok, requireOwner } from "../../../lib/assistant/apiHelpers";
import { loadInboxSettings, saveWaitHours } from "../../../lib/assistant/inboxStore";

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "GET" && req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return fail(res, 405, "Method not allowed");
  }
  const session = await requireOwner(req, res);
  if (!session) return;

  try {
    if (req.method === "GET") {
      return ok(res, { settings: await loadInboxSettings() });
    }
    const raw = (req.body || {}).waitHours;
    const hours = Number(raw);
    if (!Number.isFinite(hours) || hours <= 0) {
      return fail(res, 400, "The waiting time has to be a number of hours above zero.");
    }
    const settings = await saveWaitHours(hours);
    return ok(res, { settings, message: `Buyers are reminded after ${settings.waitHours} hours.` });
  } catch (error: any) {
    return fail(res, 400, String(error?.message || error).slice(0, 160));
  }
}

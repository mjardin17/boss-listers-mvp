// pages/api/assistant/overview.ts
// GET → the assistant's whole screen in one call: what sold, what to ship,
// who is waiting, what is low, the promises due, and which accounts are
// connected. Owner only, read-only — nothing here sends or changes anything.

import type { NextApiRequest, NextApiResponse } from "next";
import { fail, loadAssistantContext, ok, requireOwner } from "../../../lib/assistant/apiHelpers";
import { summarizeMorningList } from "../../../lib/assistant/morningList";
import { loadDrafts } from "../../../lib/assistant/store";
import { promiseReminders } from "../../../lib/assistant/promiseTracker";
import { providerStatus } from "../../../lib/assistant/providerRouter";
import { loungeAllowsPaid } from "../../../lib/buddy/lessons";

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return fail(res, 405, "Method not allowed");
  }
  const session = await requireOwner(req, res);
  if (!session) return;

  try {
    const context = await loadAssistantContext();
    const drafts = await loadDrafts();
    const reminders = promiseReminders(context.promises);

    return ok(res, {
      summary: summarizeMorningList(context.morningList),
      morningList: context.morningList,
      connections: context.connections,
      promises: reminders,
      voice: context.voice,
      drafts: drafts
        .filter((draft) => draft.status === "draft" || draft.status === "approved")
        .slice(0, 25),
      ai: providerStatus({ allowPaid: await loungeAllowsPaid() }),
      generatedAt: context.morningList.generatedAt,
    });
  } catch (error: any) {
    return fail(res, 500, `Could not build the morning list: ${String(error?.message || error).slice(0, 160)}`);
  }
}

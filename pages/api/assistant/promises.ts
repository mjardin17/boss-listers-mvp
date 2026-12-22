// pages/api/assistant/promises.ts
// GET  → everything the owner has promised, with what is due.
// POST → add a promise by hand, mark one done, or open it again.
//
// Owner only. This only touches the app's own promise book; nothing here
// messages a buyer.

import type { NextApiRequest, NextApiResponse } from "next";
import { fail, ok, requireOwner } from "../../../lib/assistant/apiHelpers";
import { loadPromises, makeId, savePromise, updatePromise } from "../../../lib/assistant/store";
import { promiseReminders } from "../../../lib/assistant/promiseTracker";

function trimmed(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const session = await requireOwner(req, res);
  if (!session) return;

  if (req.method === "GET") {
    try {
      const promises = await loadPromises();
      return ok(res, { promises, reminders: promiseReminders(promises) });
    } catch (error: any) {
      return fail(res, 500, `Could not read the promise list: ${String(error?.message || error).slice(0, 160)}`);
    }
  }

  if (req.method === "POST") {
    const body = req.body || {};
    const action = trimmed(body.action);
    const id = trimmed(body.id);

    try {
      if (action === "add") {
        const description = trimmed(body.description);
        if (!description) return fail(res, 400, "Say what was promised.");
        const now = new Date().toISOString();
        const record = await savePromise({
          id: makeId("promise"),
          source: trimmed(body.source) === "email" ? "email" : trimmed(body.source) === "whatnot" ? "whatnot" : "ebay",
          buyer: trimmed(body.buyer),
          kind: trimmed(body.kind) === "discount" ? "discount" : trimmed(body.kind) === "other" ? "other" : "ship_date",
          description,
          dueDate: trimmed(body.dueDate) || null,
          amount: Number.isFinite(Number(body.amount)) && body.amount !== undefined && body.amount !== null && body.amount !== "" ? Number(body.amount) : null,
          status: "open",
          sourceMessageId: trimmed(body.sourceMessageId) || null,
          draftId: null,
          createdAt: now,
          updatedAt: now,
        });
        return ok(res, { promise: record });
      }

      if (action === "done" || action === "reopen") {
        if (!id) return fail(res, 400, "Choose the promise.");
        const updated = await updatePromise(id, { status: action === "done" ? "done" : "open" });
        if (!updated) return fail(res, 404, "That promise is not on the list.");
        return ok(res, { promise: updated });
      }

      return fail(res, 400, "That is not something the assistant knows how to do.");
    } catch (error: any) {
      return fail(res, 500, `That did not work: ${String(error?.message || error).slice(0, 180)}`);
    }
  }

  res.setHeader("Allow", "GET, POST");
  return fail(res, 405, "Method not allowed");
}

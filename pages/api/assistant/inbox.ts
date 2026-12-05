// pages/api/assistant/inbox.ts
// GET → the one inbox. Every buyer message from every store, filed into
// conversations, tagged with the store, the buyer, the item and a status.
//
// It also returns the store panel: each store as Connected, Email only or
// Not connected, with what the owner has to do about it, and how many buyer
// messages are waiting on each one.
//
// Owner only, read-only. Nothing here sends, posts or changes anything.

import type { NextApiRequest, NextApiResponse } from "next";
import { fail, ok, requireOwner } from "../../../lib/assistant/apiHelpers";
import { loadInboxContext } from "../../../lib/assistant/inboxContext";
import { loadDrafts } from "../../../lib/assistant/store";

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return fail(res, 405, "Method not allowed");
  }
  const session = await requireOwner(req, res);
  if (!session) return;

  try {
    const context = await loadInboxContext();
    const drafts = await loadDrafts();

    const conversations = context.inbox.conversations.map((conversation) => {
      const draft = drafts.find(
        (row) =>
          row.conversationId === conversation.id &&
          (row.status === "draft" || row.status === "approved"),
      );
      return {
        ...conversation,
        draft: draft
          ? {
              id: draft.id,
              body: draft.body,
              subject: draft.subject,
              status: draft.status,
              provider: draft.provider,
              model: draft.model,
              editedByUser: draft.editedByUser,
              updatedAt: draft.updatedAt,
            }
          : null,
      };
    });

    return ok(res, {
      conversations,
      buyers: context.inbox.buyers,
      stores: context.stores,
      storeErrors: context.storeErrors,
      unansweredByStore: context.inbox.unansweredByStore,
      overdue: context.inbox.overdue.map((conversation) => conversation.id),
      waitHours: context.waitHours,
      generatedAt: context.inbox.generatedAt,
    });
  } catch (error: any) {
    return fail(res, 500, `Could not read the inbox: ${String(error?.message || error).slice(0, 160)}`);
  }
}

// pages/api/assistant/messages.ts
// GET → the real messages waiting for a reply, from eBay and from the
// mailbox, with any draft already written for each one.
//
// Owner only, read-only. Whatnot is not in this list because its Seller API
// has no buyer-message inbox — the page says that plainly.

import type { NextApiRequest, NextApiResponse } from "next";
import { fail, loadAssistantContext, ok, requireOwner } from "../../../lib/assistant/apiHelpers";
import { loadDrafts } from "../../../lib/assistant/store";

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

    const messages = context.sources.messages.map((message) => {
      const draft = drafts.find(
        (row) => row.messageId === message.id && (row.status === "draft" || row.status === "approved"),
      );
      return {
        ...message,
        bodyPreview: message.body.length > 400 ? `${message.body.slice(0, 399)}…` : message.body,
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
      messages,
      connections: context.connections,
      count: messages.length,
    });
  } catch (error: any) {
    return fail(res, 500, `Could not read the messages: ${String(error?.message || error).slice(0, 160)}`);
  }
}

// pages/api/assistant/conversation.ts
// POST { conversationId, status } → the owner puts a conversation into
//   new, needs_reply, waiting_on_buyer or done.
//
// Owner only. Nothing is sent to a buyer here.

import type { NextApiRequest, NextApiResponse } from "next";
import { fail, ok, requireOwner } from "../../../lib/assistant/apiHelpers";
import { setConversationStatus } from "../../../lib/assistant/inboxStore";

function trimmed(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return fail(res, 405, "Method not allowed");
  }
  const session = await requireOwner(req, res);
  if (!session) return;

  const body = req.body || {};
  const conversationId = trimmed(body.conversationId);
  const status = trimmed(body.status);

  if (!conversationId) return fail(res, 400, "Choose the conversation.");
  if (!status) return fail(res, 400, "Say what the status should be.");

  try {
    const row = await setConversationStatus(conversationId, status as any);
    return ok(res, { status: row, message: "Status saved." });
  } catch (error: any) {
    return fail(res, 400, String(error?.message || error).slice(0, 160));
  }
}

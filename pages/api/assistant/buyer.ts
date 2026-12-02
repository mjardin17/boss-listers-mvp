// pages/api/assistant/buyer.ts
// GET ?buyerKey=… → the whole history of one buyer, across every store.
//
// Owner only, read-only.

import type { NextApiRequest, NextApiResponse } from "next";
import { fail, ok, requireOwner } from "../../../lib/assistant/apiHelpers";
import { loadInboxContext } from "../../../lib/assistant/inboxContext";

function trimmed(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return fail(res, 405, "Method not allowed");
  }
  const session = await requireOwner(req, res);
  if (!session) return;

  const buyerKey = trimmed(req.query?.buyerKey);
  if (!buyerKey) return fail(res, 400, "Say which buyer to look up.");

  try {
    const context = await loadInboxContext();
    const buyer = context.inbox.buyers.find((row) => row.buyerKey === buyerKey);
    if (!buyer) {
      return fail(res, 404, "That buyer is not in the inbox right now.");
    }
    const conversations = buyer.conversations.map((conversation) => ({
      ...conversation,
      messages: conversation.messages.map((message) => ({
        ...message,
        bodyPreview: message.body.length > 400 ? `${message.body.slice(0, 399)}…` : message.body,
      })),
    }));
    return ok(res, { buyer: { ...buyer, conversations }, waitHours: context.waitHours });
  } catch (error: any) {
    return fail(res, 500, `Could not read that buyer: ${String(error?.message || error).slice(0, 160)}`);
  }
}

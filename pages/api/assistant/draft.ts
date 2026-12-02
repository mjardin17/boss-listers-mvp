// pages/api/assistant/draft.ts
// POST { messageId } → writes a reply to one buyer message and saves it as a
// draft. Owner only.
//
// Nothing is sent. The draft sits on the screen until the owner approves it
// and presses OK. The model only sees facts that came from a real account.

import type { NextApiRequest, NextApiResponse } from "next";
import { fail, loadAssistantContext, ok, requireOwner } from "../../../lib/assistant/apiHelpers";
import { composeDraft } from "../../../lib/assistant/draftComposer";
import { findUnknownNumbers } from "../../../lib/assistant/approval";
import { makeId, loadDrafts, saveDraft, updateDraft } from "../../../lib/assistant/store";
import type { OrderRecord } from "../../../lib/assistant/types";

function trimmed(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

/** Finds the real order this message is about, if we have one. */
export function matchOrder(message: any, orders: OrderRecord[]): OrderRecord | null {
  const orderId = trimmed(message?.orderId);
  if (orderId) {
    const exact = orders.find((order) => order.id === orderId || order.id.endsWith(`:${orderId}`));
    if (exact) return exact;
  }
  const buyer = trimmed(message?.from).toLowerCase();
  if (!buyer) return null;
  const byBuyer = orders.find((order) => order.buyer && order.buyer.toLowerCase() === buyer);
  return byBuyer || null;
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return fail(res, 405, "Method not allowed");
  }
  const session = await requireOwner(req, res);
  if (!session) return;

  const messageId = trimmed((req.body || {}).messageId);
  if (!messageId) return fail(res, 400, "Choose the message to reply to.");

  try {
    const context = await loadAssistantContext();
    const message = context.sources.messages.find((row) => row.id === messageId);
    if (!message) {
      return fail(res, 404, "That message is not waiting any more. Refresh the list and try again.");
    }

    const order = matchOrder(message, context.sources.orders);
    const composed = await composeDraft({
      message,
      order,
      voice: context.voice,
    });

    const now = new Date().toISOString();

    // Only one live draft per message: an older draft for the same buyer
    // message is put away so the list stays honest.
    for (const previous of await loadDrafts()) {
      if (previous.messageId === message.id && previous.status === "draft") {
        await updateDraft(previous.id, { status: "discarded" });
      }
    }

    const draft = await saveDraft({
      id: makeId("draft"),
      messageId: message.id,
      source: message.source,
      conversationId: message.conversationId,
      to: message.from,
      subject: composed.reply.subject || message.subject,
      body: composed.reply.body,
      provider: composed.provider,
      model: composed.model,
      status: "draft",
      editedByUser: false,
      createdAt: now,
      updatedAt: now,
      approvedBody: null,
      approvedAt: null,
      sentAt: null,
      sendError: null,
    });

    return ok(res, {
      draft,
      provider: composed.provider,
      model: composed.model,
      order: order || null,
      facts: composed.facts,
      unknownNumbers: findUnknownNumbers(composed.reply.body, composed.facts),
      skipped: composed.skipped || [],
    });
  } catch (error: any) {
    const message = String(error?.message || error);
    return fail(res, 502, `No reply could be written: ${message.slice(0, 200)}`);
  }
}

// pages/api/assistant/draft.ts
// POST { conversationId } or POST { messageId } → writes a reply in the
// owner's own voice and saves it as a draft. Owner only.
//
// Nothing is sent. The draft sits on the screen until the owner approves the
// exact words and presses OK. The model only sees facts that came from a real
// account, and the reply is checked with Zod before it is shown.

import type { NextApiRequest, NextApiResponse } from "next";
import { fail, ok, requireOwner } from "../../../lib/assistant/apiHelpers";
import { composeDraft } from "../../../lib/assistant/draftComposer";
import { findUnknownNumbers } from "../../../lib/assistant/approval";
import { makeId, loadDrafts, saveDraft, updateDraft } from "../../../lib/assistant/store";
import { loadInboxContext } from "../../../lib/assistant/inboxContext";
import { STORE_BY_ID } from "../../../lib/assistant/stores/registry";
import { recipientForConversation } from "../../../lib/assistant/sources/recipients";
import { loadVoiceProfile } from "../../../lib/assistant/store";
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

  const body = req.body || {};
  const conversationId = trimmed(body.conversationId);
  const messageId = trimmed(body.messageId);
  if (!conversationId && !messageId) {
    return fail(res, 400, "Choose the conversation to reply to.");
  }

  try {
    const context = await loadInboxContext();
    const conversations = context.inbox.conversations;

    const conversation = conversationId
      ? conversations.find((row) => row.id === conversationId)
      : conversations.find((row) => row.messages.some((message) => message.id === messageId));
    if (!conversation) {
      return fail(res, 404, "That conversation is not waiting any more. Refresh the list and try again.");
    }

    // The newest message from the buyer is the one to answer.
    const inbound = conversation.messages.filter((message) => message.direction !== "out");
    const message = inbound[inbound.length - 1] || conversation.messages[conversation.messages.length - 1];
    if (!message) {
      return fail(res, 404, "There is nothing to reply to in that conversation.");
    }

    const order = matchOrder(message, []);
    const voice = await loadVoiceProfile();
    const recipient = recipientForConversation(conversation);
    // A plain email goes back to the address it came from. A store's
    // notification email cannot be replied to by mail, so those are sent by
    // hand on the store's site.
    const replyTo =
      conversation.store === "email" ? trimmed(message.from) : conversation.buyer;
    const composed = await composeDraft({
      message,
      order,
      voice,
      extraFacts: [
        conversation.itemTitle ? `Item: ${conversation.itemTitle}` : "",
        conversation.listingId ? `Listing id: ${conversation.listingId}` : "",
        `Store: ${STORE_BY_ID[conversation.store]?.label || conversation.store}`,
      ]
        .filter(Boolean)
        .join("\n"),
    });

    const now = new Date().toISOString();

    // Only one live draft per conversation: an older draft for the same
    // conversation is put away so the list stays honest.
    for (const previous of await loadDrafts()) {
      if (previous.conversationId === conversation.id && previous.status === "draft") {
        await updateDraft(previous.id, { status: "discarded" });
      }
    }

    const draft = await saveDraft({
      id: makeId("draft"),
      messageId: message.id,
      source: conversation.store,
      conversationId: conversation.id,
      buyer: conversation.buyer,
      recipientId: trimmed(body.recipientId) || recipient.id || null,
      to: replyTo || conversation.buyer,
      subject: composed.reply.subject || conversation.subject,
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
      canSendByApi: recipient.canSend,
      openUrl: conversation.openUrl,
      recipient,
    });
  } catch (error: any) {
    const message = String(error?.message || error);
    return fail(res, 502, `No reply could be written: ${message.slice(0, 200)}`);
  }
}

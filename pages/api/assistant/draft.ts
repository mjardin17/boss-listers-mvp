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
import { loungeAllowsPaid } from "../../../lib/buddy/lessons";
import type { OrderRecord } from "../../../lib/assistant/types";
import { getEbayAccessToken, fetchEbayListingDetails } from "../../../lib/assistant/sources/ebay";
import { offerAmount, offerMessageKind, summarizeSoldComps } from "../../../lib/assistant/offerSupport";
const { listStock } = require("../../../lib/supabaseInventory");
const { fetchSoldComps } = require("../../../lib/compsIntelligence");
export const config = { maxDuration: 180 };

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
    let listingFacts: any = null;
    let compSummary: any = null;
    let offerSuggestion: any = null;
    let stockItem: any = null;
    if (conversation.store === "ebay") {
      const stock = await listStock(session.tenantId).catch(() => []);
      stockItem = stock.find((row: any) => String(row.ebay_listing_id || "") === String(message.listingId || "") || String(row.sku || "") === String(message.listingId || "")) || null;
      if (message.listingId) {
        const ebayToken = await getEbayAccessToken();
        if (ebayToken.token) listingFacts = await fetchEbayListingDetails(String(message.listingId), { token: ebayToken.token }).catch(() => null);
      }
      const kind = message.kind || offerMessageKind(message.body);
      if (kind === "offer" || kind === "counter_offer") {
        const query = String(listingFacts?.title || stockItem?.title || message.itemTitle || message.subject || "").trim();
        if (query) compSummary = summarizeSoldComps(await fetchSoldComps({ query, source: "buddy_buyer_offer_counter_suggestion", stage: "buyer_offer_reply" }).catch(() => null));
        const buyerAmount = offerAmount(message.body);
        offerSuggestion = compSummary ? { ...compSummary, buyerOffer: buyerAmount, basis: "actual returned eBay sold-comps data; suggestion only" } : { buyerOffer: buyerAmount, unavailable: true, note: "No verified sold comps were returned; no counter price is suggested." };
      }
    }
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
        conversation.listingId ? `eBay listing id: ${conversation.listingId}` : "",
        listingFacts?.title || stockItem?.title ? `Real listing title: ${listingFacts?.title || stockItem?.title}` : "",
        Number(listingFacts?.price ?? stockItem?.price) > 0 ? `Current listing price: $${Number(listingFacts?.price ?? stockItem?.price).toFixed(2)}` : "Current listing price was not available; do not guess.",
        listingFacts?.condition || stockItem?.condition ? `Listed condition: ${listingFacts?.condition || stockItem?.condition}` : "Condition was not available; do not guess.",
        listingFacts?.quantity != null || stockItem?.quantity != null ? `Available quantity: ${listingFacts?.quantity ?? stockItem?.quantity}` : "Availability was not available; do not claim stock.",
        listingFacts?.shippingService ? `Listing shipping service: ${listingFacts.shippingService}${listingFacts.shippingCost != null ? ` (${listingFacts.shippingCurrency} ${listingFacts.shippingCost.toFixed(2)})` : ""}` : "The eBay listing did not return shipping terms; do not promise a shipping price or date.",
        compSummary ? `Sold comps (${compSummary.provider}, ${compSummary.count}): low ${compSummary.low ?? "unreported"}, median ${compSummary.median}, high ${compSummary.high ?? "unreported"}. These are reference data only; the owner decides any counter-offer.` : "",
        `Store: ${STORE_BY_ID[conversation.store]?.label || conversation.store}`,
      ].filter(Boolean).join("\n"),
    }, { allowPaid: await loungeAllowsPaid() });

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
      offerSuggestion,
    });
  } catch (error: any) {
    const message = String(error?.message || error);
    return fail(res, 502, `No reply could be written: ${message.slice(0, 200)}`);
  }
}

// lib/assistant/sources/recipients.ts
// Works out who a reply should go to, for each store.
//
// Only the stores with a real send API need an id here:
//   eBay           — the conversation id is enough
//   Facebook Page  — the Graph conversation id
//   Instagram      — the Graph conversation id
//   TikTok Shop    — the conversation id
//
// Every other store has no send API at all, so no id is needed. The page
// shows "Copy reply" and "Open on site" for those.

import type { Conversation, StoreId } from "../types";

export type Recipient = {
  /** The id the store's API needs, when it has one. */
  id: string | null;
  /** The name to show. */
  name: string;
  /** True when the reply can be sent from here. */
  canSend: boolean;
  /** Where the owner opens the chat by hand. */
  openUrl: string | null;
};

/** The stores that can send a reply through their own API. */
export const API_SEND_STORES: StoreId[] = ["ebay", "facebook_page", "instagram", "tiktok_shop", "bonanza", "email"];

/** The id a reply needs, taken from the conversation. */
export function recipientForConversation(conversation: Conversation): Recipient {
  const inbound = conversation.messages.filter((message) => message.direction !== "out");
  const last = inbound[inbound.length - 1] || conversation.messages[conversation.messages.length - 1];
  const rawId = last?.conversationId || conversation.id.split(":").slice(1).join(":");

  if (conversation.store === "ebay") {
    return { id: rawId || null, name: conversation.buyer, canSend: true, openUrl: conversation.openUrl };
  }
  if (conversation.store === "facebook_page" || conversation.store === "instagram") {
    return { id: rawId || null, name: conversation.buyer, canSend: true, openUrl: conversation.openUrl };
  }
  if (conversation.store === "tiktok_shop") {
    return { id: rawId || null, name: conversation.buyer, canSend: true, openUrl: conversation.openUrl };
  }
  if (conversation.store === "bonanza") {
    return { id: rawId || null, name: conversation.buyer, canSend: true, openUrl: conversation.openUrl };
  }
  if (conversation.store === "email") {
    // The mailbox sends by address, so the buyer name is enough.
    return { id: null, name: conversation.buyer, canSend: true, openUrl: conversation.openUrl };
  }
  return { id: null, name: conversation.buyer, canSend: false, openUrl: conversation.openUrl };
}

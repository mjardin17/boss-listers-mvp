// lib/assistant/inbox.ts
// Puts every buyer message from every store into one inbox.
//
// A message comes in one of two ways:
//   - from a store's own API (eBay, Facebook Page, Instagram, TikTok Shop)
//   - from the notification email that store sent the owner
//
// Both arrive in the same shape, so the inbox does not have to care. The
// message is filed under a conversation, tagged with the store, the buyer,
// the item and a status, and the wait time is worked out.
//
// A buyer who wrote on two stores is the same buyer, so their whole history
// is shown together.

import {
  ConversationKindSchema,
  ConversationSchema,
  type BuyerHistory,
  type BuyerMessage,
  type Conversation,
  type ConversationKind,
  type ConversationStatus,
  type StoreId,
  type StoreStatus,
  type UnifiedInbox,
} from "./types";
import { STORE_BY_ID } from "./stores/registry";

/** The waiting limit, in hours, when the owner has not set one. */
export const DEFAULT_WAIT_HOURS = 12;

function trimmed(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

/** A stable key for a buyer, so the same person matches across stores. */
export function buyerKey(name: string, extra?: string | null): string {
  const clean = trimmed(name).toLowerCase().replace(/\s+/g, " ");
  if (!clean) return `unknown:${trimmed(extra || "")}`;
  return clean.replace(/[^a-z0-9@._+-]/g, "");
}

/** The key that groups messages into one conversation. */
export function conversationKey(message: BuyerMessage): string {
  if (trimmed(message.conversationId)) return `${message.source}:${message.conversationId}`;
  const buyer = buyerKey(message.buyer || message.from);
  const item = trimmed(message.listingId) || trimmed(message.itemTitle);
  if (item) return `${message.source}:email:${buyer}:${item.toLowerCase()}`;
  const subject = trimmed(message.subject).toLowerCase().replace(/^(re|fwd|fw):\s*/g, "");
  return `${message.source}:email:${buyer}:${subject.slice(0, 80) || message.id}`;
}

/** Works out how long a buyer has been waiting for a reply. */
export function waitingHoursSince(lastInboundAt: string | null, now: Date): number {
  if (!lastInboundAt) return 0;
  const time = Date.parse(lastInboundAt);
  if (!Number.isFinite(time)) return 0;
  const hours = (now.getTime() - time) / (60 * 60 * 1000);
  return hours > 0 ? Math.round(hours * 10) / 10 : 0;
}

/** Works out what a conversation is about, from the words in it. */
export function detectConversationKind(messages: BuyerMessage[]): ConversationKind {
  for (const message of messages) {
    if (message.kind) return ConversationKindSchema.parse(message.kind);
  }
  const text = messages.map((message) => `${message.subject} ${message.body}`).join(" ");
  if (/\bcounter[ -]?offer|you countered/i.test(text)) return "counter_offer";
  if (/\brefund|return (?:it|the item)|send it back|return request/i.test(text)) return "return";
  if (/\boffer\b|make an offer|new offer/i.test(text)) return "offer";
  if (/\bproblem|damaged|broken|not working|wrong item|complaint|dispute/i.test(text)) return "problem";
  if (/\bship(?:ping)? by|will ship|tracking (?:number|code)|dispatched|you promised/i.test(text)) return "promise";
  if (/\border|paid|purchase|receipt|someone bought|your sale/i.test(text)) return "order";
  if (text.includes("?")) return "question";
  return "other";
}

/**
 * The status the messages alone would give:
 *   new            — the buyer wrote and it has not been read yet
 *   needs_reply    — the buyer wrote last and is waiting
 *   waiting_on_buyer — we wrote last
 *   done           — only ever set by the owner
 */
export function deriveStatus(messages: BuyerMessage[]): ConversationStatus {
  const sorted = [...messages].sort((a, b) => Date.parse(a.receivedAt || "0") - Date.parse(b.receivedAt || "0"));
  const last = sorted[sorted.length - 1];
  if (!last) return "new";
  if (last.direction === "out") return "waiting_on_buyer";
  if (last.unread) return "new";
  return "needs_reply";
}

export type BuildInboxInput = {
  messages: BuyerMessage[];
  stores: StoreStatus[];
  waitHours?: number;
  now?: Date;
  /** Statuses the owner set by hand. */
  statusOverrides?: Record<string, ConversationStatus>;
  /** Conversations the owner marked as finished. */
  doneIds?: string[];
};

/** Builds the one inbox. */
export function buildInbox(input: BuildInboxInput): UnifiedInbox {
  const now = input.now || new Date();
  const waitHours = input.waitHours ?? DEFAULT_WAIT_HOURS;
  const overrides = input.statusOverrides || {};
  const doneIds = new Set(input.doneIds || []);

  const groups = new Map<string, BuyerMessage[]>();
  for (const message of input.messages) {
    const key = conversationKey(message);
    const list = groups.get(key) || [];
    list.push(message);
    groups.set(key, list);
  }

  const conversations: Conversation[] = [];
  for (const [key, group] of groups) {
    const sorted = [...group].sort(
      (a, b) => Date.parse(a.receivedAt || "0") - Date.parse(b.receivedAt || "0"),
    );
    const last = sorted[sorted.length - 1];
    const store = last.source as StoreId;
    const inbound = sorted.filter((message) => message.direction !== "out");
    const outbound = sorted.filter((message) => message.direction === "out");
    const lastInbound = inbound[inbound.length - 1] || null;
    const lastOutbound = outbound[outbound.length - 1] || null;

    const buyer = trimmed(last.buyer) || trimmed(lastInbound?.buyer) || trimmed(last.from) || "Unknown buyer";
    const waiting = waitingHoursSince(lastInbound?.receivedAt || null, now);
    const derived = deriveStatus(sorted);
    const status = doneIds.has(key)
      ? "done"
      : (overrides[key] as ConversationStatus | undefined) || derived;

    const openUrl =
      trimmed(last.openUrl) ||
      sorted.map((message) => trimmed(message.openUrl)).find(Boolean) ||
      STORE_BY_ID[store]?.inboxUrl ||
      null;

    conversations.push(
      ConversationSchema.parse({
        id: key,
        store,
        buyer,
        buyerKey: buyerKey(buyer, last.from),
        subject: trimmed(last.subject) || "(no subject)",
        itemTitle: trimmed(last.itemTitle) || null,
        itemSku: null,
        listingId: trimmed(last.listingId) || null,
        openUrl,
        status,
        kind: detectConversationKind(sorted),
        via: last.via === "email" ? "email" : "api",
        unread: sorted.some((message) => message.unread),
        messageCount: sorted.length,
        lastMessageAt: trimmed(last.receivedAt),
        lastInboundAt: trimmed(lastInbound?.receivedAt) || null,
        lastOutboundAt: trimmed(lastOutbound?.receivedAt) || null,
        waitingHours: waiting,
        overdue: status !== "done" && status !== "waiting_on_buyer" && waiting >= waitHours,
        manualReplyOnly: (STORE_BY_ID[store]?.sendMode || "manual") === "manual",
        messages: sorted,
      }),
    );
  }

  conversations.sort((a, b) => {
    const aTime = Date.parse(a.lastInboundAt || a.lastMessageAt || "0");
    const bTime = Date.parse(b.lastInboundAt || b.lastMessageAt || "0");
    return bTime - aTime;
  });

  // One buyer, every store.
  const byBuyer = new Map<string, BuyerHistory>();
  for (const conversation of conversations) {
    const existing = byBuyer.get(conversation.buyerKey);
    if (existing) {
      existing.conversations.push(conversation);
      existing.messageCount += conversation.messageCount;
      if (!existing.stores.includes(conversation.store)) existing.stores.push(conversation.store);
    } else {
      byBuyer.set(conversation.buyerKey, {
        buyerKey: conversation.buyerKey,
        buyer: conversation.buyer,
        stores: [conversation.store],
        conversations: [conversation],
        messageCount: conversation.messageCount,
      });
    }
  }
  const buyers = [...byBuyer.values()].sort((a, b) => b.messageCount - a.messageCount);

  // How many are waiting, per store. Every store in the panel is listed,
  // so a store with nothing waiting still shows a 0.
  const unansweredByStore: Record<string, number> = {};
  for (const store of input.stores) unansweredByStore[store.id] = 0;
  for (const conversation of conversations) {
    if (conversation.status === "done" || conversation.status === "waiting_on_buyer") continue;
    unansweredByStore[conversation.store] = (unansweredByStore[conversation.store] || 0) + 1;
  }

  const overdue = conversations.filter((conversation) => conversation.overdue);
  const stores = input.stores.map((store) => ({
    ...store,
    unanswered: unansweredByStore[store.id] || 0,
  }));

  return {
    conversations,
    buyers,
    stores,
    unansweredByStore,
    overdue,
    waitHours,
    generatedAt: now.toISOString(),
  };
}

/** The conversations a reply is still wanted for. */
export function needsReply(conversations: Conversation[]): Conversation[] {
  return conversations.filter(
    (conversation) => conversation.status === "new" || conversation.status === "needs_reply",
  );
}

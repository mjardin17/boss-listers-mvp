// lib/assistant/messagesFeed.ts
// The buyer-message drafts the owner can act on with one tap, for Buddy Live
// and the Shelfline feed. Drafts are prepared by the Morning Run reply step or
// the Inbox page; nothing here sends anything — a send is always an explicit
// POST from a screen the owner taps.
import { loadInboxContext } from "./inboxContext";
import { needsReply } from "./inbox";
import { STORE_BY_ID } from "./stores/registry";
import type { Conversation } from "./types";
import type { ReplyDraft } from "./types";

export type MessageFeedItem = {
  /** The draft id. A send or edit carries it back. */
  id: string;
  store: string;
  storeLabel: string;
  subject: string;
  itemTitle: string | null;
  body: string;
  status: string;
  canSend: boolean;
  openUrl: string | null;
  waitingHours: number | null;
  buyer: string | null;
  updatedAt: string;
};

const str = (v: unknown) => String(v ?? "").trim();

/**
 * Waiting conversations that already have a prepared reply. One item per
 * conversation: the newest draft that still needs action.
 */
export function buildMessagesFeed(conversations: Conversation[], drafts: ReplyDraft[]): MessageFeedItem[] {
  const items: MessageFeedItem[] = [];
  for (const conversation of needsReply(conversations)) {
    const inbound = conversation.messages.filter((message) => message.direction !== "out");
    const message = inbound[inbound.length - 1] || null;
    if (!message) continue;
    const draft = findDraftByMessageIn(drafts, message.id);
    if (!draft) continue;
    items.push({
      id: draft.id,
      store: conversation.store,
      storeLabel: STORE_BY_ID[conversation.store]?.label || conversation.store,
      subject: conversation.subject,
      itemTitle: conversation.itemTitle || null,
      body: draft.body,
      status: draft.status,
      canSend: conversation.manualReplyOnly !== true,
      openUrl: conversation.openUrl || null,
      waitingHours: conversation.waitingHours ?? null,
      buyer: draft.to || conversation.buyer || null,
      updatedAt: draft.updatedAt,
    });
  }
  return items.sort(
    (a, b) =>
      (b.waitingHours ?? -1) - (a.waitingHours ?? -1) ||
      String(b.updatedAt).localeCompare(String(a.updatedAt)),
  );
}

function findDraftByMessageIn(drafts: ReplyDraft[], messageId: string): ReplyDraft | null {
  const usable = drafts.filter(
    (draft) => draft.messageId === messageId && (draft.status === "draft" || draft.status === "approved"),
  );
  return usable[0] || null;
}

/**
 * The outside-screen shape. The Shelfline feed carries no buyer names, emails
 * or addresses, so this projection drops them; Buddy Live keeps the buyer.
 */
export function projectForFeed(items: MessageFeedItem[]) {
  return items.map(({ buyer: _buyer, ...rest }) => rest);
}

/** Loads the live feed: every store's unanswered messages plus their drafts. */
export async function loadMessagesFeed(options: Parameters<typeof loadInboxContext>[0] = {}) {
  const context = await loadInboxContext(options);
  const { loadDrafts } = await import("./store");
  const drafts = await loadDrafts();
  const items = buildMessagesFeed(context.inbox.conversations, drafts);
  return { items, total: needsReply(context.inbox.conversations).length, storeErrors: context.storeErrors };
}

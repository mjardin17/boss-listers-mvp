// lib/assistant/types.ts
// The one place the Jardins Assistant's shapes are written down.
//
// Every AI answer is checked against these schemas before it is shown or
// saved (the rule in ARCHITECTURE_RULES.md: "All AI outputs must be validated
// with Zod"). Every page, API route and store uses these types, so nobody
// has to guess what a field is called.
//
// Nothing here holds a key. Keys live in the server environment only and are
// never sent to the browser.

import { z } from "zod";

/* ------------------------------------------------------------------ stores */

/** Every store the owner sells on. */
export const StoreIdSchema = z.enum([
  "ebay",
  "whatnot",
  "etsy",
  "mercari",
  "poshmark",
  "depop",
  "facebook_marketplace",
  "facebook_page",
  "instagram",
  "tiktok_shop",
  "bonanza",
  "amazon",
  "shopify",
  "storefront",
  "email",
]);
export type StoreId = z.infer<typeof StoreIdSchema>;

/** Where a piece of real information came from. */
export const AssistantSourceSchema = StoreIdSchema;
export type AssistantSource = z.infer<typeof AssistantSourceSchema>;

/** What a source can do for the assistant. */
export const AssistantCapabilitySchema = z.enum(["messages", "orders", "inventory"]);
export type AssistantCapability = z.infer<typeof AssistantCapabilitySchema>;

/**
 * connected       — the account works and we read real data from it
 * not_connected   — no account set up; the page says "Not connected"
 * not_available   — the platform's API does not offer this at all
 * error           — the account is set up but the call failed
 */
export const ConnectionStateSchema = z.enum([
  "connected",
  "not_connected",
  "not_available",
  "error",
]);
export type ConnectionState = z.infer<typeof ConnectionStateSchema>;

export const SourceConnectionSchema = z.object({
  source: AssistantSourceSchema,
  label: z.string(),
  state: ConnectionStateSchema,
  /** Plain words for the page: why it is connected, or why it is not. */
  detail: z.string(),
  capabilities: z.array(AssistantCapabilitySchema),
  /** The things this source cannot do, so the page can say so plainly. */
  missing: z.array(AssistantCapabilitySchema),
  checkedAt: z.string(),
});
export type SourceConnection = z.infer<typeof SourceConnectionSchema>;

/* ----------------------------------------------------------------- message */

/**
 * One real message about a sale, from any store.
 *
 * The same shape is used whether the message came from a store's API or
 * from the notification email the store sent — so the inbox does not have to
 * care where it came from.
 */
export const BuyerMessageSchema = z.object({
  id: z.string(),
  /** The store this message belongs to. */
  source: AssistantSourceSchema,
  /** The thread it belongs to, so a reply goes back to the right place. */
  conversationId: z.string().nullable(),
  subject: z.string(),
  body: z.string(),
  from: z.string(),
  to: z.string(),
  receivedAt: z.string(),
  unread: z.boolean(),
  /** in = the buyer wrote it, out = we wrote it. */
  direction: z.enum(["in", "out"]).default("in"),
  orderId: z.string().nullable().default(null),
  itemTitle: z.string().nullable().default(null),
  itemUrl: z.string().nullable().default(null),
  /** The buyer's name, when the store or the email gives one. */
  buyer: z.string().nullable().default(null),
  /** The listing this is about, when it is known. */
  listingId: z.string().nullable().default(null),
  /** Where to open this chat on the store's own site. */
  openUrl: z.string().nullable().default(null),
  /** What the conversation is about, when it is known. */
  kind: z.enum(["question", "offer", "counter_offer", "promise", "return", "problem", "order", "other"]).nullable().default(null),
  /** How this message reached us: a store's API, or the store's email. */
  via: z.enum(["api", "email"]).default("api"),
  /** The links found in the email, so the chat on the site can be opened. */
  links: z.array(z.string()).default([]),
});
export type BuyerMessage = z.infer<typeof BuyerMessageSchema>;

/* ------------------------------------------------------------------ orders */

/** A real order from a real marketplace. */
export const OrderRecordSchema = z.object({
  id: z.string(),
  source: AssistantSourceSchema,
  status: z.string(),
  buyer: z.string(),
  itemTitle: z.string(),
  itemCount: z.number().int().nonnegative(),
  total: z.number().nullable(),
  currency: z.string(),
  placedAt: z.string(),
  shipBy: z.string().nullable(),
  trackingNumber: z.string().nullable(),
  /** True when the order is paid but still waiting to be posted. */
  needsShipping: z.boolean(),
});
export type OrderRecord = z.infer<typeof OrderRecordSchema>;

/** An item that is running out on a selling site. */
export const LowStockItemSchema = z.object({
  sku: z.string(),
  title: z.string(),
  quantity: z.number().int(),
  threshold: z.number().int(),
  source: AssistantSourceSchema,
});
export type LowStockItem = z.infer<typeof LowStockItemSchema>;

export const DraftStatusSchema = z.enum(["draft", "approved", "sent", "discarded"]);
export type DraftStatus = z.infer<typeof DraftStatusSchema>;

/** A reply the assistant wrote. It sits here until the owner says OK. */
export const ReplyDraftSchema = z.object({
  id: z.string(),
  messageId: z.string(),
  source: AssistantSourceSchema,
  conversationId: z.string().nullable(),
  /** The buyer to reply to, when the store needs one. */
  buyer: z.string().nullable().default(null),
  /** The buyer id the store's API needs, when it has one. */
  recipientId: z.string().nullable().default(null),
  to: z.string(),
  subject: z.string(),
  body: z.string(),
  /** Which AI wrote it: gemini, local, openai, anthropic. */
  provider: z.string(),
  model: z.string(),
  status: DraftStatusSchema,
  /** True when the owner changed the words before approving. */
  editedByUser: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
  /** The exact words that were approved. A send must match them. */
  approvedBody: z.string().nullable(),
  approvedAt: z.string().nullable(),
  sentAt: z.string().nullable(),
  sendError: z.string().nullable(),
});
export type ReplyDraft = z.infer<typeof ReplyDraftSchema>;

export const PromiseKindSchema = z.enum(["ship_date", "discount", "other"]);
export type PromiseKind = z.infer<typeof PromiseKindSchema>;

export const PromiseStatusSchema = z.enum(["open", "done"]);
export type PromiseStatus = z.infer<typeof PromiseStatusSchema>;

/** Something the owner said they would do, so it can be reminded about. */
export const PromiseRecordSchema = z.object({
  id: z.string(),
  source: AssistantSourceSchema,
  buyer: z.string(),
  kind: PromiseKindSchema,
  description: z.string(),
  /** The day it is due, when a day was promised. */
  dueDate: z.string().nullable(),
  /** The money involved, when a discount or refund was promised. */
  amount: z.number().nullable(),
  status: PromiseStatusSchema,
  sourceMessageId: z.string().nullable(),
  draftId: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type PromiseRecord = z.infer<typeof PromiseRecordSchema>;

export const VoiceCasingSchema = z.enum(["sentence", "lowercase", "mixed"]);
export type VoiceCasing = z.infer<typeof VoiceCasingSchema>;

/** How the owner writes, learned from the replies they approved. */
export const VoiceProfileSchema = z.object({
  sampleCount: z.number().int().nonnegative(),
  avgWords: z.number().nonnegative(),
  greeting: z.string(),
  signOff: z.string(),
  usesEmoji: z.boolean(),
  casing: VoiceCasingSchema,
  commonPhrases: z.array(z.string()),
  punctuation: z.enum(["exclamation", "period", "question"]),
  updatedAt: z.string(),
});
export type VoiceProfile = z.infer<typeof VoiceProfileSchema>;

/** The shape the AI must answer in. Checked with Zod before it is used. */
export const AiReplySchema = z.object({
  subject: z.string().min(1).max(300),
  body: z.string().min(1).max(4000),
});
export type AiReply = z.infer<typeof AiReplySchema>;

/* ------------------------------------------------------------------ stores */

/** Where a store's buyer messages come from. */
export const MessageSourceModeSchema = z.enum(["api", "email", "none"]);
export type MessageSourceMode = z.infer<typeof MessageSourceModeSchema>;

/** How a reply gets back to the buyer. */
export const SendModeSchema = z.enum(["api", "manual"]);
export type SendMode = z.infer<typeof SendModeSchema>;

/** The panel state for one store. */
export const StoreStateSchema = z.enum(["connected", "email_only", "not_connected", "error"]);
export type StoreState = z.infer<typeof StoreStateSchema>;

export const StoreStatusSchema = z.object({
  id: StoreIdSchema,
  label: z.string(),
  state: StoreStateSchema,
  /** The official API the assistant uses, when there is one. */
  apiName: z.string().nullable(),
  /** Where buyer messages come from. */
  messageSource: MessageSourceModeSchema,
  /** How a reply can be sent. */
  sendMode: SendModeSchema,
  /** Plain words for the owner: why it is like this. */
  detail: z.string(),
  /** What the owner must do to connect it. Empty when nothing is needed. */
  connectSteps: z.array(z.string()),
  /** Where the owner opens the chat on the site by hand. */
  inboxUrl: z.string().nullable(),
  /** How many buyer messages are waiting, per store. */
  unanswered: z.number().int().nonnegative(),
  checkedAt: z.string(),
});
export type StoreStatus = z.infer<typeof StoreStatusSchema>;

/* ------------------------------------------------------------------- inbox */

/** Where a conversation sits in the owner's work. */
export const ConversationStatusSchema = z.enum([
  "new",
  "needs_reply",
  "waiting_on_buyer",
  "done",
]);
export type ConversationStatus = z.infer<typeof ConversationStatusSchema>;

/** What the conversation is about. */
export const ConversationKindSchema = z.enum([
  "question",
  "offer",
  "counter_offer",
  "promise",
  "return",
  "problem",
  "order",
  "other",
]);
export type ConversationKind = z.infer<typeof ConversationKindSchema>;

export const ConversationSchema = z.object({
  id: z.string(),
  store: StoreIdSchema,
  buyer: z.string(),
  /** The same buyer across every store. */
  buyerKey: z.string(),
  subject: z.string(),
  itemTitle: z.string().nullable(),
  itemSku: z.string().nullable(),
  listingId: z.string().nullable(),
  /** A link to open this chat on the store's own site. */
  openUrl: z.string().nullable(),
  status: ConversationStatusSchema,
  kind: ConversationKindSchema,
  /** How the message reached us: a store API, or the store's email. */
  via: z.enum(["api", "email"]),
  unread: z.boolean(),
  messageCount: z.number().int().nonnegative(),
  lastMessageAt: z.string(),
  lastInboundAt: z.string().nullable(),
  lastOutboundAt: z.string().nullable(),
  /** How long the buyer has been waiting for a reply. */
  waitingHours: z.number().nonnegative(),
  /** True when the buyer has waited longer than the owner's limit. */
  overdue: z.boolean(),
  /** True when the store has no way to send a reply by API. */
  manualReplyOnly: z.boolean(),
  /** The messages in this conversation, oldest first. */
  messages: z.array(BuyerMessageSchema),
});
export type Conversation = z.infer<typeof ConversationSchema>;

/** A buyer seen on more than one store. */
export const BuyerHistorySchema = z.object({
  buyerKey: z.string(),
  buyer: z.string(),
  stores: z.array(StoreIdSchema),
  conversations: z.array(ConversationSchema),
  messageCount: z.number().int().nonnegative(),
});
export type BuyerHistory = z.infer<typeof BuyerHistorySchema>;

/** The whole inbox in one object. */
export const UnifiedInboxSchema = z.object({
  conversations: z.array(ConversationSchema),
  buyers: z.array(BuyerHistorySchema),
  stores: z.array(StoreStatusSchema),
  /** How many buyer messages are waiting, per store. */
  unansweredByStore: z.record(z.string(), z.number()),
  /** Conversations that have waited too long. */
  overdue: z.array(ConversationSchema),
  /** The waiting limit in hours. */
  waitHours: z.number(),
  generatedAt: z.string(),
});
export type UnifiedInbox = z.infer<typeof UnifiedInboxSchema>;

/* ------------------------------------------------------------ morning list */

/** The morning list the owner sees each day. */
export const MorningListSchema = z.object({
  date: z.string(),
  sold: z.array(OrderRecordSchema),
  toShip: z.array(OrderRecordSchema),
  messagesWaiting: z.array(BuyerMessageSchema),
  lowStock: z.array(LowStockItemSchema),
  promisesDue: z.array(PromiseRecordSchema),
  connections: z.array(SourceConnectionSchema),
  /** How many buyer messages are waiting, per store. */
  unansweredByStore: z.record(z.string(), z.number()).default({}),
  generatedAt: z.string(),
});
export type MorningList = z.infer<typeof MorningListSchema>;

/** A line in the "what I promised" book. */
export const PromiseReminderSchema = z.object({
  promise: PromiseRecordSchema,
  state: z.enum(["overdue", "due_today", "due_soon", "open"]),
  daysLeft: z.number().int().nullable(),
});
export type PromiseReminder = z.infer<typeof PromiseReminderSchema>;

/** Every action the assistant takes on the outside world is written down. */
export const AuditEntrySchema = z.object({
  id: z.string(),
  at: z.string(),
  action: z.string(),
  source: AssistantSourceSchema,
  detail: z.string(),
  ok: z.boolean(),
});
export type AuditEntry = z.infer<typeof AuditEntrySchema>;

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

/** Where a piece of real information came from. */
export const AssistantSourceSchema = z.enum(["ebay", "whatnot", "email"]);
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

/** A real message from a real buyer. Never invented. */
export const BuyerMessageSchema = z.object({
  id: z.string(),
  source: AssistantSourceSchema,
  /** The thread it belongs to, so a reply goes back to the right place. */
  conversationId: z.string().nullable(),
  subject: z.string(),
  body: z.string(),
  from: z.string(),
  to: z.string(),
  receivedAt: z.string(),
  unread: z.boolean(),
  orderId: z.string().nullable(),
  itemTitle: z.string().nullable(),
  itemUrl: z.string().nullable(),
});
export type BuyerMessage = z.infer<typeof BuyerMessageSchema>;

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

/** The morning list the owner sees each day. */
export const MorningListSchema = z.object({
  date: z.string(),
  sold: z.array(OrderRecordSchema),
  toShip: z.array(OrderRecordSchema),
  messagesWaiting: z.array(BuyerMessageSchema),
  lowStock: z.array(LowStockItemSchema),
  promisesDue: z.array(PromiseRecordSchema),
  connections: z.array(SourceConnectionSchema),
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

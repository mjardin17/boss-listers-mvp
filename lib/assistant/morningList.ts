// lib/assistant/morningList.ts
// The morning list: what sold, what to ship, who is waiting, what is low,
// and what the owner promised.
//
// Every line comes from a real order, a real message or the promise book.
// Nothing is filled in to make the list look fuller.

import { promiseReminders } from "./promiseTracker";
import {
  MorningListSchema,
  type BuyerMessage,
  type LowStockItem,
  type MorningList,
  type OrderRecord,
  type PromiseRecord,
  type SourceConnection,
} from "./types";

export type MorningListInput = {
  orders: OrderRecord[];
  toShip: OrderRecord[];
  messages: BuyerMessage[];
  lowStock: LowStockItem[];
  promises: PromiseRecord[];
  connections: SourceConnection[];
  now?: Date;
  /** How far back "what sold" looks. One day by default. */
  soldWindowHours?: number;
  /** How far back "messages waiting" looks. One day by default. */
  waitingWindowHours?: number;
  /** How many buyer messages are waiting, per store. */
  unansweredByStore?: Record<string, number>;
  /** The conversations that have waited too long. */
  overdue?: { id: string; store: string; buyer: string; waitingHours: number }[];
};

function hoursAgo(now: Date, hours: number) {
  return now.getTime() - hours * 60 * 60 * 1000;
}

function within(value: string | null | undefined, cutoff: number) {
  if (!value) return false;
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return false;
  return time >= cutoff;
}

/** Builds the morning list. */
export function buildMorningList(input: MorningListInput): MorningList {
  const now = input.now || new Date();
  const soldCutoff = hoursAgo(now, input.soldWindowHours ?? 24);
  const waitingCutoff = hoursAgo(now, input.waitingWindowHours ?? 24);

  const sold = input.orders
    .filter((order) => within(order.placedAt, soldCutoff))
    .sort((a, b) => Date.parse(b.placedAt || "0") - Date.parse(a.placedAt || "0"));

  const toShip = input.toShip
    .filter((order) => order.needsShipping)
    .sort((a, b) => Date.parse(a.shipBy || a.placedAt || "0") - Date.parse(b.shipBy || b.placedAt || "0"));

  const messagesWaiting = input.messages
    .filter((message) => message.unread || within(message.receivedAt, waitingCutoff))
    .sort((a, b) => Date.parse(a.receivedAt || "0") - Date.parse(b.receivedAt || "0"));

  const lowStock = [...input.lowStock].sort((a, b) => a.quantity - b.quantity);

  const promisesDue = promiseReminders(input.promises, now).filter(
    (reminder) => reminder.state === "overdue" || reminder.state === "due_today" || reminder.state === "due_soon",
  );

  return MorningListSchema.parse({
    date: now.toISOString().slice(0, 10),
    sold,
    toShip,
    messagesWaiting,
    lowStock,
    promisesDue: promisesDue.map((reminder) => reminder.promise),
    connections: input.connections,
    unansweredByStore: input.unansweredByStore || {},
    generatedAt: now.toISOString(),
  });
}

/** A one-line summary for the top of the page. */
export function summarizeMorningList(list: MorningList): string {
  const parts = [
    `${list.sold.length} sold`,
    `${list.toShip.length} to ship`,
    `${list.messagesWaiting.length} message(s) waiting`,
    `${list.lowStock.length} low on stock`,
  ];
  if (list.promisesDue.length) parts.push(`${list.promisesDue.length} promise(s) due`);
  return parts.join(" · ");
}

/**
 * The waiting count for each store, for the morning list. Only the stores
 * with something waiting are listed, so the line stays short.
 */
export function unansweredByStoreLine(counts: Record<string, number>): string {
  const entries = Object.entries(counts || {})
    .filter(([, count]) => Number(count) > 0)
    .sort((a, b) => b[1] - a[1]);
  if (!entries.length) return "No buyer messages are waiting.";
  return entries.map(([store, count]) => `${store}: ${count}`).join(" · ");
}

// lib/assistant/promiseTracker.ts
// Keeps track of what the owner told a buyer they would do.
//
// Two jobs:
//   1. Read a reply and pull out the promises in it (a ship day, a discount,
//      a refund). This is plain text work — no AI, so it cannot guess.
//   2. Say which promises are due today, due soon, or already late.

import { PromiseReminderSchema, type PromiseRecord, type PromiseReminder } from "./types";

export type ExtractedPromise = {
  kind: "ship_date" | "discount" | "other";
  description: string;
  dueDate: string | null;
  amount: number | null;
};

const WEEKDAYS: Record<string, number> = {
  sunday: 0,
  monday: 1,
  tuesday: 2,
  wednesday: 3,
  thursday: 4,
  friday: 5,
  saturday: 6,
};

function trimmed(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function startOfDay(date: Date) {
  const copy = new Date(date.getTime());
  copy.setHours(0, 0, 0, 0);
  return copy;
}

function toIsoDate(date: Date) {
  const copy = new Date(date.getTime());
  copy.setHours(12, 0, 0, 0);
  return copy.toISOString();
}

/** The day a weekday name points at: the next one, today included. */
export function nextWeekday(name: string, now: Date): Date | null {
  const target = WEEKDAYS[name.toLowerCase()];
  if (target === undefined) return null;
  const base = startOfDay(now);
  const today = base.getDay();
  const offset = (target - today + 7) % 7;
  const date = new Date(base.getTime());
  date.setDate(date.getDate() + offset);
  return date;
}

/**
 * Reads the date out of a phrase like "by Friday", "tomorrow" or "12/3".
 * Returns null when there is no date in the words.
 */
export function readDueDate(text: string, now: Date): Date | null {
  const haystack = text.toLowerCase();

  const relative = haystack.match(/\b(today|tonight|tomorrow|day after tomorrow)\b/);
  if (relative) {
    const date = startOfDay(now);
    if (relative[1] === "tomorrow") date.setDate(date.getDate() + 1);
    if (relative[1] === "day after tomorrow") date.setDate(date.getDate() + 2);
    return date;
  }

  const inDays = haystack.match(/\bin\s+(\d{1,2})\s+(day|days|week|weeks)\b/);
  if (inDays) {
    const amount = Number(inDays[1]);
    const date = startOfDay(now);
    if (inDays[2].startsWith("week")) date.setDate(date.getDate() + amount * 7);
    else date.setDate(date.getDate() + amount);
    return date;
  }

  const within = haystack.match(/\bwithin\s+(\d{1,2})\s+(day|days|business days|weeks?)\b/);
  if (within) {
    const amount = Number(within[1]);
    const date = startOfDay(now);
    if (within[2].startsWith("week")) date.setDate(date.getDate() + amount * 7);
    else date.setDate(date.getDate() + amount);
    return date;
  }

  const weekday = haystack.match(/\b(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/);
  if (weekday) {
    const date = nextWeekday(weekday[1], now);
    if (date) return date;
  }

  const monthDay = haystack.match(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/);
  if (monthDay) {
    const month = Number(monthDay[1]);
    const day = Number(monthDay[2]);
    let year = monthDay[3] ? Number(monthDay[3]) : now.getFullYear();
    if (year < 100) year += 2000;
    const date = new Date(year, month - 1, day, 12, 0, 0, 0);
    if (!monthDay[3] && date.getTime() < startOfDay(now).getTime()) {
      date.setFullYear(year + 1);
    }
    return date;
  }

  const monthName = haystack.match(
    /\b(january|february|march|april|may|june|july|august|september|october|november|december)\s+(\d{1,2})\b/,
  );
  if (monthName) {
    const monthIndex = Object.keys(WEEKDAYS).length;
    const names = [
      "january",
      "february",
      "march",
      "april",
      "may",
      "june",
      "july",
      "august",
      "september",
      "october",
      "november",
      "december",
    ];
    const month = names.indexOf(monthName[1]);
    const day = Number(monthName[2]);
    void monthIndex;
    const date = new Date(now.getFullYear(), month, day, 12, 0, 0, 0);
    if (date.getTime() < startOfDay(now).getTime()) date.setFullYear(now.getFullYear() + 1);
    return date;
  }

  return null;
}

const SHIP_RE = /\b(ship|ships|shipped|shipping|post|posts|mail|mails|send|sends)\b/i;
const DISCOUNT_RE = /(\$\s?\d+(?:\.\d{1,2})?|\b\d{1,2}\s?%)/i;
const DISCOUNT_WORD_RE = /\b(off|discount|discounted|price drop|reduce(?:d)? the price)\b/i;
const REFUND_RE = /\b(refund|reimburse|money back|credit)\b/i;

/**
 * Pulls the promises out of a message. Each one is kept only when the words
 * are actually there.
 */
export function extractPromises(text: string, now: Date = new Date()): ExtractedPromise[] {
  const source = String(text || "");
  if (!source.trim()) return [];
  const found: ExtractedPromise[] = [];

  const sentences = source
    .split(/(?<=[.!?\n])\s+/)
    .map((sentence) => sentence.trim())
    .filter(Boolean);

  for (const sentence of sentences) {
    const dueDate = readDueDate(sentence, now);

    // A refund is checked first: "I will refund the $12 shipping" is a refund,
    // not a promise to ship.
    if (REFUND_RE.test(sentence)) {
      const money = sentence.match(/\$\s?(\d+(?:\.\d{1,2})?)/);
      found.push({
        kind: "other",
        description: sentence.slice(0, 240),
        dueDate: dueDate ? toIsoDate(dueDate) : null,
        amount: money ? Number(money[1]) : null,
      });
      continue;
    }

    if (DISCOUNT_RE.test(sentence) || DISCOUNT_WORD_RE.test(sentence)) {
      const money = sentence.match(/\$\s?(\d+(?:\.\d{1,2})?)/);
      const percent = sentence.match(/\b(\d{1,2})\s?%/);
      const amount = money ? Number(money[1]) : percent ? Number(percent[1]) : null;
      found.push({
        kind: "discount",
        description: sentence.slice(0, 240),
        dueDate: dueDate ? toIsoDate(dueDate) : null,
        amount: Number.isFinite(amount as number) ? (amount as number) : null,
      });
      continue;
    }

    if (SHIP_RE.test(sentence)) {
      found.push({
        kind: "ship_date",
        description: sentence.slice(0, 240),
        dueDate: dueDate ? toIsoDate(dueDate) : null,
        amount: null,
      });
      continue;
    }
  }

  // One promise per kind per day keeps the list short and readable.
  const seen = new Set<string>();
  return found.filter((promise) => {
    const key = `${promise.kind}|${promise.dueDate || ""}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Which promises need attention now. */
export function promiseReminders(promises: PromiseRecord[], now: Date = new Date()): PromiseReminder[] {
  const today = startOfDay(now).getTime();
  return promises
    .filter((promise) => promise.status === "open")
    .map((promise) => {
      let state: PromiseReminder["state"] = "open";
      let daysLeft: number | null = null;
      if (promise.dueDate) {
        const due = startOfDay(new Date(promise.dueDate)).getTime();
        daysLeft = Math.round((due - today) / (24 * 60 * 60 * 1000));
        if (daysLeft < 0) state = "overdue";
        else if (daysLeft === 0) state = "due_today";
        else if (daysLeft <= 2) state = "due_soon";
      }
      return PromiseReminderSchema.parse({ promise, state, daysLeft });
    })
    .sort((a, b) => {
      const order = { overdue: 0, due_today: 1, due_soon: 2, open: 3 } as const;
      if (order[a.state] !== order[b.state]) return order[a.state] - order[b.state];
      return (a.daysLeft ?? 999) - (b.daysLeft ?? 999);
    });
}

/** Plain words for the state, so the page does not need its own dictionary. */
export function reminderLabel(reminder: PromiseReminder): string {
  switch (reminder.state) {
    case "overdue":
      return reminder.daysLeft === -1 ? "1 day late" : `${Math.abs(reminder.daysLeft ?? 0)} days late`;
    case "due_today":
      return "Due today";
    case "due_soon":
      return `Due in ${reminder.daysLeft} day${reminder.daysLeft === 1 ? "" : "s"}`;
    default:
      return reminder.promise.dueDate ? `Due ${trimmed(reminder.promise.dueDate).slice(0, 10)}` : "No day promised";
  }
}

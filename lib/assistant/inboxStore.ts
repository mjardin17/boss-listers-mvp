// lib/assistant/inboxStore.ts
// The assistant's own notes about the inbox: the waiting limit the owner
// set, the status they put on a conversation, and the conversations they
// marked as finished.
//
// This is the app's own local file store (lib/storage/persistenceAdapter).
// Nothing here touches the live database, and nothing here talks to a
// marketplace.

import { readCollection, writeCollection } from "../storage/persistenceAdapter";
import { DEFAULT_WAIT_HOURS } from "./inbox";
import type { ConversationStatus } from "./types";

const SETTINGS = "assistant-inbox-settings";
const STATUS = "assistant-inbox-status";

const MAX_STATUS_ROWS = 2000;

export type InboxSettings = {
  /** How long a buyer may wait before the assistant says so. */
  waitHours: number;
  /** When the owner last changed it. */
  updatedAt: string;
};

export type ConversationStatusRow = {
  conversationId: string;
  status: ConversationStatus;
  updatedAt: string;
};

async function readAll<T>(collection: string): Promise<T[]> {
  const stored = await readCollection<T>(collection);
  return stored.records || [];
}

/** The waiting limit. It is 12 hours until the owner changes it. */
export async function loadInboxSettings(): Promise<InboxSettings> {
  const rows = await readAll<InboxSettings>(SETTINGS);
  const row = rows[0];
  const hours = Number(row?.waitHours);
  if (!row || !Number.isFinite(hours) || hours <= 0) {
    return { waitHours: DEFAULT_WAIT_HOURS, updatedAt: row?.updatedAt || new Date().toISOString() };
  }
  return { waitHours: Math.min(24 * 30, Math.max(1, Math.round(hours * 10) / 10)), updatedAt: row.updatedAt };
}

/** Saves the waiting limit. */
export async function saveWaitHours(waitHours: number): Promise<InboxSettings> {
  const hours = Number(waitHours);
  if (!Number.isFinite(hours) || hours <= 0) {
    throw new Error("The waiting time has to be a number of hours above zero.");
  }
  const settings: InboxSettings = {
    waitHours: Math.min(24 * 30, Math.max(1, Math.round(hours * 10) / 10)),
    updatedAt: new Date().toISOString(),
  };
  await writeCollection(SETTINGS, [settings]);
  return settings;
}

/** The status the owner set on each conversation. */
export async function loadStatusOverrides(): Promise<Record<string, ConversationStatus>> {
  const rows = await readAll<ConversationStatusRow>(STATUS);
  const map: Record<string, ConversationStatus> = {};
  for (const row of rows) {
    if (!row?.conversationId) continue;
    if (["new", "needs_reply", "waiting_on_buyer", "done"].includes(row.status)) {
      map[row.conversationId] = row.status;
    }
  }
  return map;
}

/** The conversations the owner marked as finished. */
export async function loadDoneIds(): Promise<string[]> {
  const rows = await readAll<ConversationStatusRow>(STATUS);
  return rows.filter((row) => row.status === "done").map((row) => row.conversationId);
}

/** Sets the status of one conversation. */
export async function setConversationStatus(
  conversationId: string,
  status: ConversationStatus,
): Promise<ConversationStatusRow> {
  if (!conversationId) throw new Error("That conversation is not known.");
  if (!["new", "needs_reply", "waiting_on_buyer", "done"].includes(status)) {
    throw new Error("That status is not one of the four.");
  }
  const rows = await readAll<ConversationStatusRow>(STATUS);
  const row: ConversationStatusRow = {
    conversationId,
    status,
    updatedAt: new Date().toISOString(),
  };
  const next = [row, ...rows.filter((entry) => entry.conversationId !== conversationId)].slice(0, MAX_STATUS_ROWS);
  await writeCollection(STATUS, next);
  return row;
}

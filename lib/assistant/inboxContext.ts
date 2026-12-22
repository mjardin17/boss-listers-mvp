// lib/assistant/inboxContext.ts
// Loads the one inbox: every store's messages, filed into conversations,
// with the store panel and the waiting limit.
//
// This is used by the API routes and the page. It reads real accounts only.

import { buildInbox } from "./inbox";
import { loadDoneIds, loadInboxSettings, loadStatusOverrides } from "./inboxStore";
import { readAllStoreMessages } from "./sources/allStores";
import { buildStoreStatus } from "./stores/status";
import type { StoreStatus, UnifiedInbox } from "./types";

export type InboxContext = {
  inbox: UnifiedInbox;
  stores: StoreStatus[];
  /** Why a store is not connected, for the panel. */
  storeErrors: Record<string, string>;
  waitHours: number;
};

export type LoadInboxOptions = {
  env?: Record<string, string | undefined>;
  fetchImpl?: (url: string, init?: Record<string, any>) => Promise<any>;
  now?: Date;
  messageLimit?: number;
};

/** Reads every store and builds the inbox. */
export async function loadInboxContext(options: LoadInboxOptions = {}): Promise<InboxContext> {
  const read = await readAllStoreMessages({
    env: options.env,
    fetchImpl: options.fetchImpl,
    messageLimit: options.messageLimit,
  });

  const [settings, statusOverrides, doneIds] = await Promise.all([
    loadInboxSettings(),
    loadStatusOverrides(),
    loadDoneIds(),
  ]);

  const storeErrors: Record<string, string> = {};
  for (const probe of read.probes) {
    if (probe.error) storeErrors[probe.id] = probe.error;
  }

  // The first pass gives the counts, the second pass uses them on the panel.
  const provisional = buildInbox({
    messages: read.messages,
    stores: buildStoreStatus({ probes: read.probes, mailReady: read.mailReady }),
    waitHours: settings.waitHours,
    now: options.now,
    statusOverrides,
    doneIds,
  });

  const stores = buildStoreStatus({
    probes: read.probes,
    mailReady: read.mailReady,
    unansweredByStore: provisional.unansweredByStore,
  });

  const inbox = buildInbox({
    messages: read.messages,
    stores,
    waitHours: settings.waitHours,
    now: options.now,
    statusOverrides,
    doneIds,
  });

  return { inbox, stores, storeErrors, waitHours: settings.waitHours };
}

// lib/assistant/stores/status.ts
// Works out, for every store, whether it is Connected, Email only or
// Not connected — and what the owner has to do about it.
//
// Nothing here is guessed. A store is "Connected" only when a real call to
// its own API succeeded. A store with no message API is "Email only" — the
// store's notifications still reach the owner by email, so its buyers are
// still tracked.

import { STORES, STORE_BY_ID, type StoreDefinition } from "./registry";
import type { StoreId, StoreState, StoreStatus } from "../types";

export type StoreProbe = {
  id: StoreId;
  /** The store is connected when a real API call worked. */
  connected: boolean;
  /** Something went wrong. */
  error?: string;
  /** The mailbox is set up, so notification email is read. */
  mailReady?: boolean;
};

export type BuildStoreStatusInput = {
  probes: StoreProbe[];
  mailReady: boolean;
  checkedAt?: string;
  unansweredByStore?: Record<string, number>;
};

/** The plain words shown on a store panel. */
export function describeStore(store: StoreDefinition, state: StoreState, mailReady: boolean): string {
  switch (state) {
    case "connected":
      return store.messageSource === "api"
        ? `Connected. Buyer messages come from ${store.apiName}.`
        : "Connected.";
    case "email_only":
      return mailReady
        ? `Email only. ${store.note} The store's emails are read from the mailbox.`
        : `Email only. ${store.note} The mailbox is not set up yet, so these emails are not being read.`;
    case "error":
      return "Set up, but the last read did not work. The reason is in the server log.";
    case "not_connected":
    default:
      return "Not connected on this server yet.";
  }
}

/** Builds the store panel. */
export function buildStoreStatus(input: BuildStoreStatusInput): StoreStatus[] {
  const checkedAt = input.checkedAt || new Date().toISOString();
  const probes = new Map(input.probes.map((probe) => [probe.id, probe]));

  return STORES.map((store) => {
    const probe = probes.get(store.id);
    let state: StoreState;

    if (store.messageSource === "email") {
      // The store has no message API. It is "Email only" once the mailbox
      // can read its notifications, and "Not connected" before that.
      state = input.mailReady ? "email_only" : "not_connected";
    } else if (store.id === "email") {
      state = input.mailReady ? "connected" : "not_connected";
    } else if (probe?.connected) {
      state = "connected";
    } else if (probe?.error) {
      state = "error";
    } else {
      state = "not_connected";
    }

    const connectSteps = [...store.connectSteps];
    if (state === "email_only" && !input.mailReady) {
      connectSteps.unshift("Set up the mailbox first (MAIL_IMAP_HOST, MAIL_USERNAME, MAIL_PASSWORD).");
    }

    return {
      id: store.id,
      label: store.label,
      state,
      apiName: store.apiName,
      messageSource: store.messageSource,
      sendMode: store.sendMode,
      detail: describeStore(store, state, input.mailReady),
      connectSteps: state === "connected" ? [] : connectSteps,
      inboxUrl: store.inboxUrl,
      unanswered: input.unansweredByStore?.[store.id] || 0,
      checkedAt,
    };
  });
}

/** The plain label the page shows on a store chip. */
export function storeStateLabel(state: StoreState): string {
  switch (state) {
    case "connected":
      return "Connected";
    case "email_only":
      return "Email only";
    case "error":
      return "Not working";
    case "not_connected":
    default:
      return "Not connected";
  }
}

/** The colour a store chip uses. */
export function storeStateColor(state: StoreState): string {
  switch (state) {
    case "connected":
      return "#2f9e63";
    case "email_only":
      return "#c08a2e";
    case "error":
      return "#c04a4a";
    case "not_connected":
    default:
      return "#6b7686";
  }
}

/** The stores whose replies can be sent through an API. */
export function apiSendStores(): StoreId[] {
  return STORES.filter((store) => store.sendMode === "api").map((store) => store.id);
}

/** The stores whose replies must be copied and sent by hand. */
export function manualSendStores(): StoreId[] {
  return STORES.filter((store) => store.sendMode === "manual").map((store) => store.id);
}

export { STORE_BY_ID };

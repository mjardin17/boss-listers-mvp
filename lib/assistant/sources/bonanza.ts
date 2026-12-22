// lib/assistant/sources/bonanza.ts
// Reads and sends Bonanza buyer messages.
//
// Official API used: Bonanza "Bonapitit".
//   POST https://api.bonanza.com/api_requests/secure_request
//     body: { "getMessagesListRequest": { ... } }  — the list of threads
//     body: { "getMessagesRequest": { messageId } } — one thread's messages
//     body: { "createMessageRequest": { replyTo, body } } — a reply
//
// Headers on every secure call: X-BONANZLE-API-DEV-NAME and
// X-BONANZLE-API-CERT-NAME. The seller's token goes in the body as
// requesterCredentials.bonanzleAuthToken, never in a header.
//
// These are the exact calls from the official reference. Nothing is sent
// unless the owner says OK.

import { BuyerMessageSchema, type BuyerMessage } from "../types";

type FetchLike = (url: string, init?: Record<string, any>) => Promise<any>;

const SECURE_URL = "https://api.bonanza.com/api_requests/secure_request";

export type BonanzaSettings = {
  devId: string;
  certId: string;
  authToken: string;
};

export function bonanzaSettings(env: Record<string, string | undefined> = process.env): BonanzaSettings {
  return {
    devId: String(env.BONANZA_DEV_ID || "").trim(),
    certId: String(env.BONANZA_CERT_ID || "").trim(),
    authToken: String(env.BONANZA_ACCESS_TOKEN || "").trim(),
  };
}

export function bonanzaConfigured(settings: BonanzaSettings): boolean {
  return Boolean(settings.devId && settings.certId && settings.authToken);
}

/** One secure Bonanza call. */
export async function callBonanza(options: {
  settings: BonanzaSettings;
  method: string;
  body?: Record<string, unknown>;
  fetchImpl?: FetchLike;
}): Promise<any> {
  const fetchImpl = options.fetchImpl || (globalThis.fetch as FetchLike);
  const { settings } = options;
  if (!bonanzaConfigured(settings)) {
    throw new Error("Bonanza is not connected on this server.");
  }
  const name = options.method.endsWith("Request") ? options.method : `${options.method}Request`;
  const responseName = name.replace(/Request$/, "Response");
  const payload = {
    [name]: {
      requesterCredentials: { bonanzleAuthToken: settings.authToken },
      ...(options.body || {}),
    },
  };

  const res = await fetchImpl(SECURE_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "X-BONANZLE-API-DEV-NAME": settings.devId,
      "X-BONANZLE-API-CERT-NAME": settings.certId,
    },
    body: JSON.stringify(payload),
    signal: typeof AbortSignal !== "undefined" ? AbortSignal.timeout(20_000) : undefined,
  });
  const json = await res.json().catch(() => null);
  if (!json) throw new Error(`Bonanza did not answer (HTTP ${res.status}).`);
  if (json.ack && json.ack !== "Success") {
    const raw = json.errorMessage;
    const errors = raw?.error || raw;
    const list = Array.isArray(errors) ? errors : errors ? [errors] : [];
    const detail = list
      .map((entry: any) => (typeof entry === "string" ? entry : String(entry?.message || entry?.type || "")))
      .filter(Boolean)
      .join("; ");
    throw new Error(`Bonanza did not answer: ${detail || `ack=${json.ack}`}`);
  }
  return json[responseName] || json;
}

/** Bonanza sends the body as HTML. This keeps the words. */
export function bonanzaText(body: unknown): string {
  if (typeof body !== "string") return "";
  return body
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Turns one Bonanza message into a buyer message. */
export function normalizeBonanzaMessage(input: { message: any; threadId?: string | number | null }): BuyerMessage | null {
  const body = bonanzaText(input.message?.body);
  if (!body) return null;
  const from = String(input.message?.from || "").trim();
  const to = String(input.message?.to || "").trim();
  const id = input.message?.id;
  const threadId = input.threadId ?? id ?? null;
  const sentAt = String(input.message?.sentAt || "");
  const isFromUs = Boolean(to) && from.toLowerCase() !== to.toLowerCase() && input.message?.fromIsSeller === true;

  return BuyerMessageSchema.parse({
    id: `bonanza:${id ?? `${threadId}-${sentAt}`}`,
    source: "bonanza",
    conversationId: threadId === null ? null : String(threadId),
    subject: String(input.message?.subject || "").trim() || "Bonanza message",
    body: body.slice(0, 8000),
    from: isFromUs ? "you" : from || "buyer",
    to: isFromUs ? from || "buyer" : to || "you",
    receivedAt: sentAt,
    unread: input.message?.read === false,
    direction: isFromUs ? "out" : "in",
    orderId: null,
    itemTitle: null,
    itemUrl: null,
    buyer: isFromUs ? null : from || null,
    listingId: null,
    openUrl: "https://www.bonanza.com/your_items/messages",
    kind: null,
    via: "api",
  });
}

/**
 * The seller's own user name, from the official getUser call. It is needed
 * to tell which messages in a thread we wrote.
 */
export async function fetchBonanzaSellerName(options: {
  settings: BonanzaSettings;
  fetchImpl?: FetchLike;
}): Promise<string> {
  try {
    const user = await callBonanza({
      settings: options.settings,
      method: "getUser",
      fetchImpl: options.fetchImpl,
    });
    return String(user?.userName || user?.name || "").trim();
  } catch {
    return "";
  }
}

/** The seller is the account the token belongs to. */
function markDirection(message: any, sellerName: string) {
  if (!sellerName) return message;
  const from = String(message?.from || "").trim().toLowerCase();
  return { ...message, fromIsSeller: from === sellerName.trim().toLowerCase() };
}

/** Reads the buyer's message threads and their messages. */
export async function fetchBonanzaMessages(options: {
  settings: BonanzaSettings;
  fetchImpl?: FetchLike;
  threadLimit?: number;
  sellerName?: string;
}): Promise<BuyerMessage[]> {
  const threadLimit = options.threadLimit ?? 15;
  const sellerName = options.sellerName || (await fetchBonanzaSellerName({ settings: options.settings, fetchImpl: options.fetchImpl }));
  const list = await callBonanza({
    settings: options.settings,
    method: "getMessagesList",
    body: {
      filter: { read: false },
      pagination: { entriesPerPage: Math.min(200, Math.max(1, threadLimit)), pageNumber: 1 },
    },
    fetchImpl: options.fetchImpl,
  });

  const threads: any[] = Array.isArray(list?.messagesList) ? list.messagesList : [];
  const messages: BuyerMessage[] = [];

  for (const thread of threads.slice(0, threadLimit)) {
    const threadId = thread?.id ?? null;
    // The list gives the newest message; getMessages gives the whole thread.
    let details: any[] = [];
    try {
      const detail = await callBonanza({
        settings: options.settings,
        method: "getMessages",
        body: { messageId: threadId },
        fetchImpl: options.fetchImpl,
      });
      details = Array.isArray(detail?.messages) ? detail.messages : [];
    } catch {
      details = [];
    }
    if (!details.length && thread?.body) details = [thread];

    for (const raw of details) {
      const normalized = normalizeBonanzaMessage({
        message: markDirection(raw, sellerName),
        threadId,
      });
      if (normalized) messages.push(normalized);
    }
  }
  return messages;
}

/** Sends a reply to a Bonanza thread. */
export async function sendBonanzaMessage(options: {
  settings: BonanzaSettings;
  conversationId: string;
  body: string;
  fetchImpl?: FetchLike;
}): Promise<{ ok: boolean; detail: string }> {
  const replyTo = Number(options.conversationId);
  if (!Number.isFinite(replyTo)) {
    return { ok: false, detail: "No Bonanza conversation was given." };
  }
  try {
    const data = await callBonanza({
      settings: options.settings,
      method: "createMessage",
      body: { replyTo, body: options.body },
      fetchImpl: options.fetchImpl,
    });
    const id = data?.message?.id;
    return { ok: true, detail: id ? `Sent (message ${id}).` : "Sent." };
  } catch (error: any) {
    return { ok: false, detail: String(error?.message || error).slice(0, 160) };
  }
}

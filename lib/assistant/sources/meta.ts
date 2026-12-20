// lib/assistant/sources/meta.ts
// Reads and sends buyer conversations for the Facebook Page and Instagram.
//
// Official API used: the Graph API Conversations API.
//   GET  /{page-id}/conversations?platform=messenger|instagram
//   GET  /{conversation-id}?fields=messages
//   POST /{page-id}/messages          (Messenger)
//   POST /{ig-user-id}/messages       (Instagram)
//
// Permissions the owner's token needs: pages_read_engagement, pages_messaging
// and pages_manage_metadata for the Page; instagram_basic and
// instagram_manage_messages for Instagram.
//
// The token never leaves the server.

import { BuyerMessageSchema, type BuyerMessage } from "../types";

type FetchLike = (url: string, init?: Record<string, any>) => Promise<any>;

const GRAPH = "https://graph.facebook.com";
const GRAPH_VERSION = "v25.0";
const TIMEOUT_MS = 20_000;

export type MetaPlatform = "messenger" | "instagram";

export type MetaSettings = {
  pageId: string;
  pageToken: string;
  igUserId: string;
  igToken: string;
};

function trimmed(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

/** Reads the Meta settings from the server environment. */
export function readMetaSettings(env: Record<string, string | undefined> = process.env): MetaSettings {
  return {
    pageId: trimmed(env.FB_PAGE_ID),
    pageToken: trimmed(env.FB_ACCESS_TOKEN),
    igUserId: trimmed(env.IG_USER_ID) || trimmed(env.INSTAGRAM_USER_ID) || trimmed(env.IG_BUSINESS_ACCOUNT_ID),
    igToken: trimmed(env.IG_ACCESS_TOKEN) || trimmed(env.INSTAGRAM_ACCESS_TOKEN),
  };
}

export function metaConfigured(
  platform: MetaPlatform,
  settings: MetaSettings,
): { ok: boolean; reason: string } {
  if (platform === "messenger") {
    if (!settings.pageId || !settings.pageToken) {
      return { ok: false, reason: "Facebook Page is not connected on this server (FB_PAGE_ID and FB_ACCESS_TOKEN)." };
    }
    return { ok: true, reason: "" };
  }
  if (!settings.pageId || !settings.pageToken) {
    return { ok: false, reason: "Instagram is not connected on this server (FB_PAGE_ID and FB_ACCESS_TOKEN)." };
  }
  if (!settings.igUserId || !settings.igToken) {
    return { ok: false, reason: "Instagram is not connected on this server (IG_USER_ID and IG_ACCESS_TOKEN)." };
  }
  return { ok: true, reason: "" };
}

/**
 * Reads the body of a Graph answer. The body may be read as text or as
 * JSON, so both are handled here.
 */
async function readGraphBody(res: any): Promise<{ text: string; json: any }> {
  let text = "";
  if (typeof res?.text === "function") {
    text = String(await res.text().catch(() => ""));
  } else if (typeof res?.json === "function") {
    try {
      const json = await res.json();
      return { text: JSON.stringify(json ?? ""), json };
    } catch {
      text = "";
    }
  }
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { text, json };
}

async function graphGet(url: string, token: string, fetchImpl: FetchLike) {
  const target = new URL(url);
  target.searchParams.set("access_token", token);
  const res = await fetchImpl(target.toString(), {
    method: "GET",
    headers: { Accept: "application/json" },
    signal: typeof AbortSignal !== "undefined" ? AbortSignal.timeout(TIMEOUT_MS) : undefined,
  });
  const { text, json } = await readGraphBody(res);
  if (!res.ok) {
    const detail = json?.error?.message || String(text).slice(0, 160);
    const error: any = new Error(`Meta did not answer: ${detail}`);
    error.status = res.status;
    throw error;
  }
  return json;
}

/** Turns one Graph message into a buyer message. */
export function normalizeMetaMessage(input: {
  store: "facebook_page" | "instagram";
  conversationId: string;
  message: any;
  buyerName?: string;
}): BuyerMessage | null {
  const body = trimmed(input.message?.message);
  if (!body) return null;
  const from = trimmed(input.message?.from);
  const isFromPage = from && from === input.conversationId;
  const created = trimmed(input.message?.created_time);
  const when = created ? new Date(Number(created) * 1000).toISOString() : "";
  const sender = input.buyerName || trimmed(input.message?.from_name) || "buyer";
  return BuyerMessageSchema.parse({
    id: `meta:${input.store}:${trimmed(input.message?.id) || input.conversationId}`,
    source: input.store,
    conversationId: input.conversationId,
    subject: input.buyerName ? `Message from ${input.buyerName}` : "Buyer message",
    body,
    from: isFromPage ? "you" : sender,
    to: isFromPage ? input.buyerName || "buyer" : "you",
    receivedAt: when,
    unread: false,
    direction: "in",
    orderId: null,
    itemTitle: null,
    itemUrl: null,
    buyer: sender,
    listingId: null,
    openUrl: input.store === "instagram" ? "https://www.instagram.com/direct/inbox/" : "https://www.facebook.com/messages/",
    kind: null,
    via: "api",
  });
}

/**
 * Reads the conversations for one platform. The list call gives the
 * conversation ids; each one is then read for its messages.
 */
export async function fetchMetaConversations(options: {
  platform: MetaPlatform;
  settings: MetaSettings;
  fetchImpl?: FetchLike;
  limit?: number;
}): Promise<BuyerMessage[]> {
  const fetchImpl = options.fetchImpl || (globalThis.fetch as FetchLike);
  const { settings, platform } = options;
  const token = platform === "instagram" ? settings.pageToken || settings.igToken : settings.pageToken;

  const list = await graphGet(
    `${GRAPH}/${GRAPH_VERSION}/${settings.pageId}/conversations?platform=${platform}&limit=25`,
    token,
    fetchImpl,
  );
  const conversations: any[] = Array.isArray(list?.data) ? list.data : [];
  const limit = options.limit ?? 12;
  const messages: BuyerMessage[] = [];

  for (const conversation of conversations.slice(0, limit)) {
    const conversationId = trimmed(conversation?.id);
    if (!conversationId) continue;
    let detail: any = null;
    try {
      detail = await graphGet(
        `${GRAPH}/${GRAPH_VERSION}/${conversationId}?fields=messages{id,message,from,created_time}`,
        token,
        fetchImpl,
      );
    } catch {
      continue;
    }
    const raw: any[] = Array.isArray(detail?.messages?.data) ? detail.messages.data : [];
    for (const message of raw) {
      const normalized = normalizeMetaMessage({
        store: platform === "instagram" ? "instagram" : "facebook_page",
        conversationId,
        message,
      });
      if (normalized) messages.push(normalized);
    }
  }
  return messages;
}

/**
 * Sends a reply. Messenger goes to the Page; Instagram goes to the
 * professional account, falling back to the Page if that is refused.
 */
export async function sendMetaMessage(options: {
  platform: MetaPlatform;
  settings: MetaSettings;
  recipientId: string;
  body: string;
  fetchImpl?: FetchLike;
}): Promise<{ ok: boolean; detail: string }> {
  const fetchImpl = options.fetchImpl || (globalThis.fetch as FetchLike);
  const { settings, platform } = options;
  const token = platform === "instagram" ? settings.igToken || settings.pageToken : settings.pageToken;
  const payload = {
    recipient: { id: options.recipientId },
    message: { text: options.body },
  };

  const targets: string[] = [];
  if (platform === "instagram") {
    if (settings.igUserId) targets.push(`${GRAPH}/${GRAPH_VERSION}/${settings.igUserId}/messages`);
    if (settings.pageId) targets.push(`${GRAPH}/${GRAPH_VERSION}/${settings.pageId}/messages`);
  } else if (settings.pageId) {
    targets.push(`${GRAPH}/${GRAPH_VERSION}/${settings.pageId}/messages`);
  }
  if (!targets.length) return { ok: false, detail: "Meta is not connected on this server." };

  let lastError = "";
  for (const url of targets) {
    const target = new URL(url);
    target.searchParams.set("access_token", token);
    try {
      const res = await fetchImpl(target.toString(), {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(payload),
        signal: typeof AbortSignal !== "undefined" ? AbortSignal.timeout(TIMEOUT_MS) : undefined,
      });
      const { text, json } = await readGraphBody(res);
      if (res.ok) return { ok: true, detail: "Sent." };
      lastError = json?.error?.message || `HTTP ${res.status}`;
    } catch (error: any) {
      lastError = String(error?.message || error).slice(0, 140);
    }
  }
  return { ok: false, detail: `Meta would not send it: ${lastError}` };
}

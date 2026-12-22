// lib/assistant/sources/tiktokShop.ts
// Reads and sends TikTok Shop buyer conversations.
//
// Official API used: the Customer Service API (version 202309).
//   GET  /customer_service/202309/conversations
//   GET  /customer_service/202309/conversations/{conversation_id}/messages
//   POST /customer_service/202309/conversations/{conversation_id}/messages
//
// Required scope: seller.customer_service. The shop must authorise the app,
// and the seller access token and shop_cipher are needed on every call.
//
// These are the exact paths from the official Partner Center reference. No
// other TikTok endpoint is used, and nothing is sent unless the owner says OK.

import { BuyerMessageSchema, type BuyerMessage } from "../types";

type FetchLike = (url: string, init?: Record<string, any>) => Promise<any>;

const API_VERSION = "202309";
const CATEGORY = "customer_service";

export type TikTokShopSettings = {
  appKey: string;
  appSecret: string;
  accessToken: string;
  shopCipher: string;
};

export function tiktokShopSettings(env: Record<string, string | undefined> = process.env): TikTokShopSettings {
  return {
    appKey: String(env.TIKTOK_SHOP_APP_KEY || "").trim(),
    appSecret: String(env.TIKTOK_SHOP_APP_SECRET || "").trim(),
    accessToken: String(env.TIKTOK_SHOP_ACCESS_TOKEN || env.TIKTOK_SHOP_SELLER_ACCESS_TOKEN || "").trim(),
    shopCipher: String(env.TIKTOK_SHOP_SHOP_CIPHER || "").trim(),
  };
}

export function tiktokShopConfigured(settings: TikTokShopSettings): boolean {
  return Boolean(settings.appKey && settings.appSecret && settings.accessToken && settings.shopCipher);
}

/**
 * The official signing rules for the 202309 style:
 *   1. query parameters except sign and access_token, sorted A-Z
 *   2. joined as {key}{value}
 *   3. the request path (as shown in the reference) is prepended
 *   4. the raw body is appended
 *   5. wrapped as app_secret + input + app_secret
 *   6. HMAC-SHA256 keyed with app_secret, lowercase hex
 */
export function signTikTokRequest(options: {
  appSecret: string;
  pathname: string;
  query: Record<string, string | number | undefined>;
  body?: string;
}): string {
  const crypto = require("crypto") as typeof import("crypto");
  const keys = Object.keys(options.query)
    .filter((key) => key !== "sign" && key !== "access_token" && options.query[key] !== undefined && options.query[key] !== "")
    .sort();
  let input = options.pathname + keys.map((key) => `${key}${options.query[key]}`).join("");
  if (options.body) input += options.body;
  input = options.appSecret + input + options.appSecret;
  return crypto.createHmac("sha256", options.appSecret).update(input, "utf8").digest("hex");
}

/** One signed Customer Service API call. */
export async function callTikTokCustomerService(options: {
  settings: TikTokShopSettings;
  method: "GET" | "POST";
  pathname: string;
  query?: Record<string, string | number | undefined>;
  json?: unknown;
  fetchImpl?: FetchLike;
}): Promise<any> {
  const fetchImpl = options.fetchImpl || (globalThis.fetch as FetchLike);
  const { settings } = options;
  if (!tiktokShopConfigured(settings)) {
    throw new Error("TikTok Shop is not connected on this server.");
  }
  const body = options.json === undefined ? "" : JSON.stringify(options.json);
  const query: Record<string, string | number | undefined> = {
    app_key: settings.appKey,
    timestamp: String(Math.floor(Date.now() / 1000)),
    shop_cipher: settings.shopCipher,
    ...(options.query || {}),
  };
  const sign = signTikTokRequest({
    appSecret: settings.appSecret,
    pathname: options.pathname,
    query,
    body,
  });
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === "") continue;
    search.set(key, String(value));
  }
  search.set("sign", sign);

  const host = process.env.TIKTOK_SHOP_API_HOST || "https://open-api.tiktokglobalshop.com";
  const res = await fetchImpl(`${host}${options.pathname}?${search.toString()}`, {
    method: options.method,
    headers: {
      "content-type": "application/json",
      "x-tts-access-token": settings.accessToken,
    },
    body: options.json === undefined ? undefined : body,
    signal: typeof AbortSignal !== "undefined" ? AbortSignal.timeout(20_000) : undefined,
  });
  const json = await res.json().catch(() => null);
  if (!json || json.code !== 0) {
    throw new Error(`TikTok Shop did not answer: ${json?.message || `HTTP ${res.status}`}`);
  }
  return json.data || {};
}

/** The text of one message. TikTok sends it as a JSON string. */
export function readTikTokText(content: unknown, plaintext?: unknown): string {
  if (typeof plaintext === "string" && plaintext.trim()) return plaintext.trim();
  if (typeof content !== "string") return "";
  try {
    const parsed = JSON.parse(content);
    if (parsed && typeof parsed.content === "string") return parsed.content.trim();
  } catch {
    /* not JSON — use it as it is */
  }
  return content.trim();
}

/** Turns one Customer Service conversation into a buyer message. */
export function normalizeTikTokMessage(input: {
  conversation: any;
  message: any;
}): BuyerMessage | null {
  const body = readTikTokText(input.message?.content, input.message?.plaintext);
  if (!body) return null;
  const senderRole = String(input.message?.sender?.role || "").toUpperCase();
  const isFromShop = senderRole === "SELLER" || senderRole === "CS_AGENT";
  const senderName = String(input.message?.sender?.nickname || "").trim();
  const createTime = Number(input.message?.create_time || 0);
  const conversationId = String(input.conversation?.id || input.conversation?.conversation_id || "");
  const latest = input.conversation?.latest_message;

  return BuyerMessageSchema.parse({
    id: `tiktok_shop:${String(input.message?.id || `${conversationId}-${createTime}`)}`,
    source: "tiktok_shop",
    conversationId: conversationId || null,
    subject: senderName ? `${senderName} on TikTok Shop` : "TikTok Shop message",
    body: body.slice(0, 8000),
    from: isFromShop ? "you" : senderName || "buyer",
    to: isFromShop ? senderName || "buyer" : "you",
    receivedAt: createTime ? new Date(createTime * 1000).toISOString() : "",
    unread: Number(input.conversation?.unread_count || 0) > 0,
    direction: isFromShop ? "out" : "in",
    orderId: null,
    itemTitle: null,
    itemUrl: null,
    buyer: isFromShop ? null : senderName || null,
    listingId: null,
    openUrl: "https://seller-us.tiktok.com/creator-center/",
    kind: null,
    via: "api",
  });
}

/** Reads the conversations and their messages. */
export async function fetchTikTokShopMessages(options: {
  settings: TikTokShopSettings;
  fetchImpl?: FetchLike;
  conversationLimit?: number;
  messageLimit?: number;
}): Promise<BuyerMessage[]> {
  const conversationLimit = options.conversationLimit ?? 10;
  const messageLimit = options.messageLimit ?? 10;
  const list = await callTikTokCustomerService({
    settings: options.settings,
    method: "GET",
    pathname: `/${CATEGORY}/${API_VERSION}/conversations`,
    query: { page_size: Math.min(20, Math.max(1, conversationLimit)), locale: "en", need_session_id: "false" },
    fetchImpl: options.fetchImpl,
  });

  const conversations: any[] = Array.isArray(list?.conversations) ? list.conversations : [];
  const messages: BuyerMessage[] = [];

  for (const conversation of conversations.slice(0, conversationLimit)) {
    const conversationId = String(conversation?.id || "").trim();
    if (!conversationId) continue;
    const buyerParticipant = (conversation?.participants || []).find(
      (participant: any) => String(participant?.role || "").toUpperCase() === "BUYER",
    );
    const buyerName = String(buyerParticipant?.nickname || "").trim();

    const details = await callTikTokCustomerService({
      settings: options.settings,
      method: "GET",
      pathname: `/${CATEGORY}/${API_VERSION}/conversations/${encodeURIComponent(conversationId)}/messages`,
      query: {
        page_size: Math.min(10, Math.max(1, messageLimit)),
        locale: "en",
        sort_order: "DESC",
        sort_field: "create_time",
        need_plaintext: "true",
      },
      fetchImpl: options.fetchImpl,
    });

    const raw: any[] = Array.isArray(details?.messages) ? details.messages : [];
    for (const message of raw) {
      const normalized = normalizeTikTokMessage({ conversation, message });
      if (normalized) {
        if (!normalized.buyer && buyerName) normalized.buyer = buyerName;
        messages.push(normalized);
      }
    }
    // The conversation list already carries the newest message when the
    // detail call is short. Keep it so nothing is lost.
    if (latest(conversation) && !messages.some((message) => message.conversationId === conversationId)) {
      const normalized = normalizeTikTokMessage({ conversation, message: conversation.latest_message });
      if (normalized) messages.push(normalized);
    }
  }
  return messages;
}

function latest(conversation: any) {
  return Boolean(conversation?.latest_message);
}

/** Sends a reply to a TikTok Shop conversation. */
export async function sendTikTokShopMessage(options: {
  settings: TikTokShopSettings;
  conversationId: string;
  body: string;
  fetchImpl?: FetchLike;
}): Promise<{ ok: boolean; detail: string }> {
  if (!options.conversationId) return { ok: false, detail: "No TikTok Shop conversation was given." };
  try {
    const data = await callTikTokCustomerService({
      settings: options.settings,
      method: "POST",
      pathname: `/${CATEGORY}/${API_VERSION}/conversations/${encodeURIComponent(options.conversationId)}/messages`,
      json: { type: "TEXT", content: JSON.stringify({ content: options.body.slice(0, 2000) }) },
      fetchImpl: options.fetchImpl,
    });
    return { ok: true, detail: data?.message_id ? `Sent (${data.message_id}).` : "Sent." };
  } catch (error: any) {
    return { ok: false, detail: String(error?.message || error).slice(0, 160) };
  }
}

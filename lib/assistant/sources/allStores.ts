// lib/assistant/sources/allStores.ts
// Reads buyer messages from every store that has an API, and files the
// notification email from every store that does not.
//
// The rule the owner set: use the store's real official API wherever buyer
// messages can actually be read, and never invent an endpoint. So each
// reader here is bound to a real operation in that store's official
// reference:
//
//   eBay             GET /commerce/message/v1/conversation
//   Facebook Page    GET /{page-id}/conversations  (Graph API)
//   Instagram        GET /{page-id}/conversations?platform=instagram
//   TikTok Shop      GET /customer_service/202309/conversations
//   Everything else  the store's own notification email
//
// One slow or broken store never stops the others.

import { fetchEbayMessages, getEbayAccessToken } from "./ebay";
import { fetchMailMessages, readMailSettings } from "./email";
import { fetchMetaConversations, metaConfigured, readMetaSettings } from "./meta";
import { fetchTikTokShopMessages, tiktokShopConfigured, tiktokShopSettings } from "./tiktokShop";
import { bonanzaConfigured, bonanzaSettings, fetchBonanzaMessages } from "./bonanza";
import { attributeEmail } from "../stores/emailIntake";
import { STORES } from "../stores/registry";
import type { BuyerMessage, StoreId } from "../types";

type FetchLike = (url: string, init?: Record<string, any>) => Promise<any>;

export type StoreReadResult = {
  id: StoreId;
  connected: boolean;
  error: string | null;
  messages: BuyerMessage[];
};

export type AllStoresInput = {
  env?: Record<string, string | undefined>;
  fetchImpl?: FetchLike;
  messageLimit?: number;
  tenantId?: string;
};

function trimmed(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

/** eBay — the Commerce Message API. */
export async function readEbayMessagesForInbox(input: AllStoresInput): Promise<StoreReadResult> {
  const env = input.env || process.env;
  try {
    const token = await getEbayAccessToken(env);
    if (!token.token) {
      return { id: "ebay", connected: false, error: token.reason, messages: [] };
    }
    const messages = await fetchEbayMessages({
      token: token.token,
      fetchImpl: input.fetchImpl,
      env,
      limit: input.messageLimit ?? 50,
    });
    return { id: "ebay", connected: true, error: null, messages };
  } catch (error: any) {
    return {
      id: "ebay",
      connected: false,
      error: String(error?.message || error).slice(0, 200),
      messages: [],
    };
  }
}

/** Facebook Page and Instagram — the Graph API Conversations API. */
export async function readMetaMessagesForInbox(input: AllStoresInput): Promise<StoreReadResult[]> {
  const env = input.env || process.env;
  const settings = readMetaSettings(env);
  const results: StoreReadResult[] = [];

  for (const [platform, id] of [
    ["messenger", "facebook_page"],
    ["instagram", "instagram"],
  ] as const) {
    const check = metaConfigured(platform, settings);
    if (!check.ok) {
      results.push({ id, connected: false, error: check.reason, messages: [] });
      continue;
    }
    try {
      const messages = await fetchMetaConversations({
        platform,
        settings,
        fetchImpl: input.fetchImpl,
        limit: 10,
      });
      results.push({ id, connected: true, error: null, messages });
    } catch (error: any) {
      results.push({
        id,
        connected: false,
        error: String(error?.message || error).slice(0, 200),
        messages: [],
      });
    }
  }
  return results;
}

/** TikTok Shop — the Customer Service API. */
export async function readTikTokMessagesForInbox(input: AllStoresInput): Promise<StoreReadResult> {
  const env = input.env || process.env;
  const settings = tiktokShopSettings(env);
  if (!tiktokShopConfigured(settings)) {
    return {
      id: "tiktok_shop",
      connected: false,
      error: "TikTok Shop is not connected on this server.",
      messages: [],
    };
  }
  try {
    const messages = await fetchTikTokShopMessages({
      settings,
      fetchImpl: input.fetchImpl,
      conversationLimit: 10,
      messageLimit: 10,
    });
    return { id: "tiktok_shop", connected: true, error: null, messages };
  } catch (error: any) {
    return {
      id: "tiktok_shop",
      connected: false,
      error: String(error?.message || error).slice(0, 200),
      messages: [],
    };
  }
}

/** Bonanza — the Bonapitit messages API. */
export async function readBonanzaMessagesForInbox(input: AllStoresInput): Promise<StoreReadResult> {
  const env = input.env || process.env;
  const settings = bonanzaSettings(env);
  if (!bonanzaConfigured(settings)) {
    return {
      id: "bonanza",
      connected: false,
      error: "Bonanza is not connected on this server.",
      messages: [],
    };
  }
  try {
    const messages = await fetchBonanzaMessages({
      settings,
      fetchImpl: input.fetchImpl,
      threadLimit: 15,
    });
    return { id: "bonanza", connected: true, error: null, messages };
  } catch (error: any) {
    return {
      id: "bonanza",
      connected: false,
      error: String(error?.message || error).slice(0, 200),
      messages: [],
    };
  }
}

/**
 * Files the mailbox under the stores it belongs to.
 *
 * The mailbox is the only way in for every store with no message API, so
 * each email is worked out: which store, which buyer, which item, and the
 * link that opens the chat on the site.
 */
export async function readMailForInbox(input: AllStoresInput): Promise<{
  result: StoreReadResult;
  mailReady: boolean;
  messages: BuyerMessage[];
}> {
  const env = input.env || process.env;
  const settings = readMailSettings(env);
  if (!settings) {
    return {
      result: { id: "email", connected: false, error: "Email is not connected on this server.", messages: [] },
      mailReady: false,
      messages: [],
    };
  }
  const read = await fetchMailMessages({
    settings,
    env,
    fetchImpl: input.fetchImpl,
    limit: input.messageLimit ?? 60,
  });
  if (read.error) {
    return {
      result: { id: "email", connected: false, error: read.error, messages: [] },
      mailReady: false,
      messages: [],
    };
  }

  const messages: BuyerMessage[] = [];
  for (const message of read.messages) {
    const filed = attributeEmail({
      id: message.id,
      from: message.from,
      subject: message.subject,
      body: message.body,
      links: message.links || [],
      receivedAt: message.receivedAt,
      unread: message.unread,
    });
    messages.push({
      ...message,
      source: filed.store,
      conversationId: filed.conversationId,
      buyer: filed.buyer || null,
      listingId: filed.listingId,
      itemTitle: filed.itemTitle,
      openUrl: filed.openUrl,
      kind: filed.kind,
      via: "email",
    });
  }

  return {
    result: { id: "email", connected: true, error: null, messages: [] },
    mailReady: true,
    messages,
  };
}

/** Reads every store's buyer messages. */
export async function readAllStoreMessages(input: AllStoresInput = {}): Promise<{
  messages: BuyerMessage[];
  probes: { id: StoreId; connected: boolean; error?: string }[];
  mailReady: boolean;
}> {
  const [ebay, meta, tiktok, bonanza, mail] = await Promise.all([
    readEbayMessagesForInbox(input),
    readMetaMessagesForInbox(input),
    readTikTokMessagesForInbox(input),
    readBonanzaMessagesForInbox(input),
    readMailForInbox(input),
  ]);

  const seen = new Set<string>();
  const messages: BuyerMessage[] = [];
  for (const message of [
    ...ebay.messages,
    ...meta.flatMap((row) => row.messages),
    ...tiktok.messages,
    ...bonanza.messages,
    ...mail.messages,
  ]) {
    if (seen.has(message.id)) continue;
    seen.add(message.id);
    messages.push(message);
  }
  messages.sort((a, b) => Date.parse(b.receivedAt || "0") - Date.parse(a.receivedAt || "0"));

  const probes = [
    { id: "ebay" as StoreId, connected: ebay.connected, error: ebay.error || undefined },
    ...meta.map((row) => ({ id: row.id, connected: row.connected, error: row.error || undefined })),
    { id: "tiktok_shop" as StoreId, connected: tiktok.connected, error: tiktok.error || undefined },
    { id: "bonanza" as StoreId, connected: bonanza.connected, error: bonanza.error || undefined },
  ];

  return { messages, probes, mailReady: mail.mailReady };
}

/** The stores that have a message API at all. */
export const API_MESSAGE_STORE_IDS = STORES.filter((store) => store.messageSource === "api").map((store) => store.id);

/** The stores whose buyers are tracked from email. */
export const EMAIL_MESSAGE_STORE_IDS = STORES.filter((store) => store.messageSource === "email").map((store) => store.id);

export { trimmed };

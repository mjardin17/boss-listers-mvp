// lib/assistant/sources/ebay.ts
// Reads real buyer messages, real orders and real stock from eBay.
//
// Nothing here is invented. If the eBay account is not set up on the server,
// the caller gets "Not connected" — never a made-up message.
//
// The OAuth token comes from the app's own eBay connector
// (lib/channels/apiConnectors.js), so there is one eBay login in this app,
// not two.

import {
  BuyerMessageSchema,
  LowStockItemSchema,
  OrderRecordSchema,
  type BuyerMessage,
  type LowStockItem,
  type OrderRecord,
  type SourceConnection,
} from "../types";

type FetchLike = (url: string, init?: Record<string, any>) => Promise<any>;

export function normalizeEbayListingDetails(item:any) {
  if(!item||typeof item!=="object")return null;
  const current=item.SellingStatus?.CurrentPrice;
  const price=Number(typeof current==="object"?current["#text"]:current);
  const rawServices=item.ShippingDetails?.ShippingServiceOptions;const services:any[]=Array.isArray(rawServices)?rawServices:rawServices?[rawServices]:[];
  const ship=services[0]||{};const shipCost=Number(typeof ship.ShippingServiceCost==="object"?ship.ShippingServiceCost["#text"]:ship.ShippingServiceCost);
  return {title:trimmed(item.Title)||null,price:Number.isFinite(price)?price:null,condition:trimmed(item.ConditionDisplayName)||null,quantity:Number.isFinite(Number(item.Quantity)-Number(item.SellingStatus?.QuantitySold||0))?Math.max(0,Number(item.Quantity)-Number(item.SellingStatus?.QuantitySold||0)):null,shippingService:trimmed(ship.ShippingService)||null,shippingCost:Number.isFinite(shipCost)?shipCost:null,shippingCurrency:trimmed(ship.ShippingServiceCost?.CurrencyID)||"USD"};
}

export async function fetchEbayListingDetails(itemId:string,options:{token:string;fetchImpl?:FetchLike;env?:Record<string,string|undefined>}) {
  if(!/^\d{6,20}$/.test(String(itemId||"")))throw new Error("eBay listing ID is invalid.");
  const fetchImpl=options.fetchImpl||(globalThis.fetch as FetchLike),env=options.env||process.env;
  const {XMLParser}=require("fast-xml-parser");const xml=`<?xml version="1.0" encoding="utf-8"?><GetItemRequest xmlns="urn:ebay:apis:eBLBaseComponents"><ItemID>${itemId}</ItemID><DetailLevel>ReturnAll</DetailLevel></GetItemRequest>`;
  const response=await fetchImpl(`${ebayBaseUrl(env)}/ws/api.dll`,{method:"POST",headers:{"Content-Type":"text/xml","X-EBAY-API-SITEID":"0","X-EBAY-API-COMPATIBILITY-LEVEL":"1155","X-EBAY-API-CALL-NAME":"GetItem","X-EBAY-API-IAF-TOKEN":options.token},body:xml,signal:typeof AbortSignal!=="undefined"?AbortSignal.timeout(20_000):undefined});
  const parsed=new XMLParser({ignoreAttributes:false,attributeNamePrefix:"@_"}).parse(await response.text());const result=parsed?.GetItemResponse;
  if(!response.ok||!result||result.Ack==="Failure")throw new Error(result?.Errors?.LongMessage||`eBay listing detail lookup failed (${response.status}).`);
  return normalizeEbayListingDetails(result.Item);
}

export type EbayReadResult<T> = {
  state: "connected" | "not_connected" | "error";
  detail: string;
  data: T;
};

const API_BASE = "https://api.ebay.com";
const TIMEOUT_MS = 20_000;

function trimmed(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function money(value: unknown): number | null {
  const amount = Number(value);
  return Number.isFinite(amount) ? amount : null;
}

export function ebayBaseUrl(env: Record<string, string | undefined> = process.env) {
  return env.EBAY_ENVIRONMENT === "sandbox" ? "https://api.sandbox.ebay.com" : API_BASE;
}

export type AccessTokenResult = { token: string | null; reason: string };

/**
 * The app's eBay access token. Uses the shared server credential (the same
 * one the rest of the app uses for the owner's own store). Returns null when
 * eBay is not set up — the caller then reports "Not connected".
 */
export async function getEbayAccessToken(
  env: Record<string, string | undefined> = process.env,
): Promise<AccessTokenResult> {
  if (!trimmed(env.EBAY_CLIENT_ID) || !trimmed(env.EBAY_CLIENT_SECRET) || !trimmed(env.EBAY_REFRESH_TOKEN)) {
    return { token: null, reason: "eBay is not connected on this server." };
  }
  try {
    // Reuse the connector that already knows how to refresh an eBay token.
    const { EbayConnector } = require("../../channels/apiConnectors");
    const connector = new EbayConnector();
    const token = await connector._getAccessToken();
    if (!token) return { token: null, reason: "eBay did not give back a token." };
    return { token, reason: "" };
  } catch (error: any) {
    return { token: null, reason: `eBay would not let the server in: ${String(error?.message || error).slice(0, 160)}` };
  }
}

async function ebayGet(
  path: string,
  token: string,
  options: { fetchImpl?: FetchLike; env?: Record<string, string | undefined>; query?: Record<string, string | number> } = {},
) {
  const fetchImpl = options.fetchImpl || (globalThis.fetch as FetchLike);
  const env = options.env || process.env;
  const base = ebayBaseUrl(env);
  const url = new URL(`${base}${path}`);
  for (const [key, value] of Object.entries(options.query || {})) url.searchParams.set(key, String(value));
  const res = await fetchImpl(url.toString(), {
    method: "GET",
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
    signal: typeof AbortSignal !== "undefined" ? AbortSignal.timeout(TIMEOUT_MS) : undefined,
  });
  const text = await res.text().catch(() => "");
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  if (!res.ok) {
    const detail = json?.errors?.[0]?.message || json?.message || String(text).slice(0, 160);
    const error: any = new Error(`eBay ${path} failed (${res.status}): ${detail}`);
    error.status = res.status;
    throw error;
  }
  return json;
}

/** Turns one eBay conversation into a buyer message. */
export function normalizeEbayConversation(conversation: any): BuyerMessage | null {
  if (!conversation || typeof conversation !== "object") return null;
  const latest = conversation.latestMessage || {};
  const body = trimmed(latest.messageBody) || trimmed(latest.messageText);
  const conversationId = trimmed(conversation.conversationId);
  if (!conversationId || !body) return null;
  const referenceId = trimmed(conversation.referenceId) || null;
  const sender = trimmed(latest.senderUsername) || trimmed(latest.senderUserName) || "buyer";
  const offerText = `${conversation.conversationTitle || latest.subject || ""} ${body}`;
  const kind = /\bcounter[ -]?offer\b|\bcountered\b/i.test(offerText) ? "counter_offer" : /\boffer\b|\bwould you take\b|\bbest price\b/i.test(offerText) ? "offer" : null;
  return BuyerMessageSchema.parse({
    id: `ebay:${conversationId}`,
    source: "ebay",
    conversationId,
    subject: trimmed(conversation.conversationTitle) || trimmed(latest.subject) || "(no subject)",
    body,
    from: sender,
    to: trimmed(latest.recipientUsername) || trimmed(latest.recipientUserName) || "",
    receivedAt: trimmed(latest.createdDate) || trimmed(conversation.createdDate) || "",
    unread: Number(conversation.unreadCount || 0) > 0,
    direction: "in",
    orderId: referenceId,
    itemTitle: null,
    itemUrl: referenceId ? `https://www.ebay.com/itm/${referenceId}` : null,
    buyer: sender,
    listingId: referenceId,
    openUrl: `https://www.ebay.com/messages/`,
    kind,
    via: "api",
  });
}

/** Turns one eBay order into an order record. */
export function normalizeEbayOrder(order: any): OrderRecord | null {
  if (!order || typeof order !== "object") return null;
  const id = trimmed(order.orderId);
  if (!id) return null;
  const items = Array.isArray(order.orderItems) ? order.orderItems : [];
  const first = items[0] || {};
  const status = trimmed(order.orderStatus) || "UNKNOWN";
  const needsShipping = ["AWAITING_SHIPMENT", "PAYMENT_PENDING"].includes(status);
  return OrderRecordSchema.parse({
    id: `ebay:${id}`,
    source: "ebay",
    status,
    buyer: trimmed(order.buyerUsername) || "",
    itemTitle: trimmed(first.title) || (items.length > 1 ? `${items.length} items` : "(item)"),
    itemCount: items.reduce((sum: number, item: any) => sum + Math.max(1, Number(item?.quantity || 1)), 0),
    total: money(order.orderTotal?.value ?? order.orderTotal),
    currency: trimmed(order.orderTotal?.currency) || "USD",
    placedAt: trimmed(order.createdDate) || "",
    shipBy: trimmed(order.shipByDate) || null,
    trackingNumber: trimmed(order.trackingNumber) || null,
    needsShipping,
  });
}

/** Turns one eBay fulfillment order (something waiting to go out) into a record. */
export function normalizeEbayFulfillment(order: any): OrderRecord | null {
  if (!order || typeof order !== "object") return null;
  const id = trimmed(order.orderId);
  if (!id) return null;
  const items = Array.isArray(order.lineItems) ? order.lineItems : [];
  const first = items[0] || {};
  const status = trimmed(order.fulfillmentStatus) || "UNKNOWN";
  return OrderRecordSchema.parse({
    id: `ebay:${id}`,
    source: "ebay",
    status,
    buyer: trimmed(order.buyerUsername) || "",
    itemTitle: trimmed(first.title) || (items.length > 1 ? `${items.length} items` : "(item)"),
    itemCount: items.reduce((sum: number, item: any) => sum + Math.max(1, Number(item?.quantity || 1)), 0),
    total: null,
    currency: "USD",
    placedAt: trimmed(order.creationDate) || trimmed(order.createdDate) || "",
    shipBy: trimmed(order.shipByDate) || null,
    trackingNumber: trimmed(order.trackingNumber) || null,
    needsShipping: status === "AWAITING_SHIPMENT",
  });
}

/** Turns one eBay inventory item into a low-stock row. */
export function normalizeEbayInventoryItem(item: any, threshold: number): LowStockItem | null {
  if (!item || typeof item !== "object") return null;
  const sku = trimmed(item.sku);
  if (!sku) return null;
  const quantity = Number(item.availableQuantity);
  if (!Number.isFinite(quantity) || quantity > threshold) return null;
  const product = item.product || {};
  const title = trimmed(product.title) || trimmed(item.productTitle) || sku;
  return LowStockItemSchema.parse({
    sku,
    title,
    quantity: Math.max(0, Math.trunc(quantity)),
    threshold,
    source: "ebay",
  });
}

/**
 * Every buyer conversation eBay will show us. The list call gives the newest
 * message in each conversation, which is enough to write a reply.
 */
export async function fetchEbayMessages(options: {
  token: string;
  fetchImpl?: FetchLike;
  env?: Record<string, string | undefined>;
  limit?: number;
}): Promise<BuyerMessage[]> {
  const json = await ebayGet("/commerce/message/v1/conversation", options.token, {
    fetchImpl: options.fetchImpl,
    env: options.env,
    query: {
      conversation_status: "ACTIVE",
      limit: options.limit ?? 50,
      offset: 0,
    },
  });
  const conversations = Array.isArray(json?.conversations) ? json.conversations : [];
  return conversations
    .map(normalizeEbayConversation)
    .filter((message: BuyerMessage | null): message is BuyerMessage => Boolean(message));
}

/** The full message thread for one conversation, oldest first. */
export async function fetchEbayConversation(
  conversationId: string,
  options: { token: string; fetchImpl?: FetchLike; env?: Record<string, string | undefined> },
): Promise<BuyerMessage[]> {
  const json = await ebayGet(`/commerce/message/v1/conversation/${encodeURIComponent(conversationId)}`, options.token, {
    fetchImpl: options.fetchImpl,
    env: options.env,
    query: { conversation_type: "FROM_MEMBERS", limit: 50, offset: 0 },
  });
  const messages = Array.isArray(json?.messages) ? json.messages : [];
  return messages
    .map((message: any) => {
      const body = trimmed(message?.messageBody) || trimmed(message?.messageText);
      if (!body) return null;
      const sender = trimmed(message?.senderUsername) || trimmed(message?.senderUserName) || "buyer";
      return BuyerMessageSchema.parse({
        id: `ebay:${trimmed(message?.messageId) || conversationId}`,
        source: "ebay",
        conversationId,
        subject: trimmed(message?.subject) || "(no subject)",
        body,
        from: sender,
        to: trimmed(message?.recipientUsername) || trimmed(message?.recipientUserName) || "",
        receivedAt: trimmed(message?.createdDate) || "",
        unread: message?.readStatus === false,
        direction: "in",
        orderId: null,
        itemTitle: null,
        itemUrl: null,
        buyer: sender,
        listingId: null,
        openUrl: `https://www.ebay.com/messages/`,
        kind: /\bcounter[ -]?offer\b|\bcountered\b/i.test(body) ? "counter_offer" : /\boffer\b|\bwould you take\b|\bbest price\b/i.test(body) ? "offer" : null,
        via: "api",
      });
    })
    .filter((message: BuyerMessage | null): message is BuyerMessage => Boolean(message));
}

/** Recent orders, newest first. */
export async function fetchEbayOrders(options: {
  token: string;
  fetchImpl?: FetchLike;
  env?: Record<string, string | undefined>;
  limit?: number;
}): Promise<OrderRecord[]> {
  const json = await ebayGet("/sell/order/v1/orders", options.token, {
    fetchImpl: options.fetchImpl,
    env: options.env,
    query: { limit: options.limit ?? 50, offset: 0 },
  });
  const orders = Array.isArray(json?.orders) ? json.orders : [];
  return orders.map(normalizeEbayOrder).filter((order: OrderRecord | null): order is OrderRecord => Boolean(order));
}

/** Orders that are paid and still waiting to be posted. */
export async function fetchEbayFulfillmentOrders(options: {
  token: string;
  fetchImpl?: FetchLike;
  env?: Record<string, string | undefined>;
}): Promise<OrderRecord[]> {
  const json = await ebayGet("/sell/fulfillment/v1/fulfillment_order", options.token, {
    fetchImpl: options.fetchImpl,
    env: options.env,
    query: { limit: 50, offset: 0 },
  });
  const orders = Array.isArray(json?.fulfillmentOrders) ? json.fulfillmentOrders : [];
  return orders.map(normalizeEbayFulfillment).filter((order: OrderRecord | null): order is OrderRecord => Boolean(order));
}

/**
 * Items that are running out. The list call is cheap; the details are only
 * fetched for the handful of items that are actually low.
 */
export async function fetchEbayLowStock(options: {
  token: string;
  fetchImpl?: FetchLike;
  env?: Record<string, string | undefined>;
  threshold?: number;
  maxDetails?: number;
}): Promise<LowStockItem[]> {
  const threshold = options.threshold ?? 2;
  const json = await ebayGet("/sell/inventory/v1/inventory_item", options.token, {
    fetchImpl: options.fetchImpl,
    env: options.env,
    query: { limit: 200, offset: 0 },
  });
  const items = Array.isArray(json?.inventoryItems) ? json.inventoryItems : [];
  const low = items
    .map((item: any) => normalizeEbayInventoryItem(item, threshold))
    .filter((item: LowStockItem | null): item is LowStockItem => Boolean(item));
  const limited = low.slice(0, options.maxDetails ?? 12);
  const detailed = await Promise.all(
    limited.map(async (item: LowStockItem) => {
      try {
        const detail = await ebayGet(
          `/sell/inventory/v1/inventory_item/${encodeURIComponent(item.sku)}`,
          options.token,
          { fetchImpl: options.fetchImpl, env: options.env },
        );
        const title = trimmed(detail?.product?.title);
        return title ? { ...item, title } : item;
      } catch {
        return item;
      }
    }),
  );
  return detailed;
}

/** Sends a reply to one eBay conversation. Only called after the owner says OK. */
export async function sendEbayMessage(options: {
  token: string;
  conversationId: string;
  body: string;
  subject?: string;
  fetchImpl?: FetchLike;
  env?: Record<string, string | undefined>;
}): Promise<{ ok: boolean; messageId: string | null; detail: string }> {
  const fetchImpl = options.fetchImpl || (globalThis.fetch as FetchLike);
  const env = options.env || process.env;
  const base = ebayBaseUrl(env);
  const res = await fetchImpl(`${base}/commerce/message/v1/send_message`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${options.token}`,
      Accept: "application/json",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      conversationId: options.conversationId,
      messageText: options.body,
      ...(options.subject ? { subject: options.subject } : {}),
    }),
  });
  const text = await res.text().catch(() => "");
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  if (!res.ok) {
    const detail = json?.errors?.[0]?.message || json?.message || String(text).slice(0, 200);
    return { ok: false, messageId: null, detail: `eBay would not send it: ${detail}` };
  }
  return {
    ok: true,
    messageId: trimmed(json?.messageId) || null,
    detail: "Sent on eBay.",
  };
}

/** The eBay column of the connections table. */
export function ebayConnection(
  state: SourceConnection["state"],
  detail: string,
  capabilities: SourceConnection["capabilities"] = [],
): SourceConnection {
  const all: SourceConnection["capabilities"] = ["messages", "orders", "inventory"];
  return {
    source: "ebay",
    label: "eBay",
    state,
    detail,
    capabilities,
    missing: state === "connected" ? all.filter((capability) => !capabilities.includes(capability)) : all,
    checkedAt: new Date().toISOString(),
  };
}

export const EBAY_TIMEOUT_MS = TIMEOUT_MS;

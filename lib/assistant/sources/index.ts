// lib/assistant/sources/index.ts
// Reads every account the assistant can see, in one go.
//
// Rules that matter here:
//   - Real data only. Every number on the page came from eBay, Whatnot or
//     the mailbox.
//   - When an account is not set up, the page says "Not connected" with the
//     reason. It never fills the gap with made-up results.
//   - One slow or broken account never stops the others. Each source is read
//     on its own and reports its own state.

import {
  fetchEbayFulfillmentOrders,
  fetchEbayLowStock,
  fetchEbayMessages,
  fetchEbayOrders,
  getEbayAccessToken,
  ebayConnection,
} from "./ebay";
import { WHATNOT_NO_MESSAGES, fetchWhatnotOrders, whatnotConfigured, whatnotConnection } from "./whatnot";
import { emailConnection, fetchMailMessages, readMailSettings } from "./email";
import { attributeEmail } from "../stores/emailIntake";
import type { BuyerMessage, LowStockItem, OrderRecord, SourceConnection } from "../types";

export type SourceBundle = {
  connections: SourceConnection[];
  messages: BuyerMessage[];
  orders: OrderRecord[];
  lowStock: LowStockItem[];
};

export type ReadOptions = {
  env?: Record<string, string | undefined>;
  fetchImpl?: (url: string, init?: Record<string, any>) => Promise<any>;
  lowStockThreshold?: number;
  messageLimit?: number;
  orderLimit?: number;
};

function plain(reason: string) {
  return reason.replace(/\s+/g, " ").trim();
}

/** Reads eBay: messages, orders, what still needs posting, and low stock. */
export async function readEbay(options: ReadOptions = {}): Promise<{
  connection: SourceConnection;
  messages: BuyerMessage[];
  orders: OrderRecord[];
  toShip: OrderRecord[];
  lowStock: LowStockItem[];
}> {
  const env = options.env || process.env;
  const token = await getEbayAccessToken(env);
  if (!token.token) {
    return {
      connection: ebayConnection("not_connected", plain(token.reason)),
      messages: [],
      orders: [],
      toShip: [],
      lowStock: [],
    };
  }

  const capabilities: SourceConnection["capabilities"] = [];
  const problems: string[] = [];
  let messages: BuyerMessage[] = [];
  let orders: OrderRecord[] = [];
  let toShip: OrderRecord[] = [];
  let lowStock: LowStockItem[] = [];

  const [messageResult, orderResult, shipResult, stockResult] = await Promise.allSettled([
    fetchEbayMessages({ token: token.token, fetchImpl: options.fetchImpl, env, limit: options.messageLimit ?? 50 }),
    fetchEbayOrders({ token: token.token, fetchImpl: options.fetchImpl, env, limit: options.orderLimit ?? 50 }),
    fetchEbayFulfillmentOrders({ token: token.token, fetchImpl: options.fetchImpl, env }),
    fetchEbayLowStock({
      token: token.token,
      fetchImpl: options.fetchImpl,
      env,
      threshold: options.lowStockThreshold ?? 2,
    }),
  ]);

  if (messageResult.status === "fulfilled") {
    messages = messageResult.value;
    capabilities.push("messages");
  } else {
    problems.push(`messages: ${plain(String(messageResult.reason?.message || messageResult.reason))}`);
  }
  if (orderResult.status === "fulfilled") {
    orders = orderResult.value;
    capabilities.push("orders");
  } else {
    problems.push(`orders: ${plain(String(orderResult.reason?.message || orderResult.reason))}`);
  }
  if (shipResult.status === "fulfilled") {
    toShip = shipResult.value;
  } else {
    problems.push(`what to ship: ${plain(String(shipResult.reason?.message || shipResult.reason))}`);
  }
  if (stockResult.status === "fulfilled") {
    lowStock = stockResult.value;
    capabilities.push("inventory");
  } else {
    problems.push(`stock: ${plain(String(stockResult.reason?.message || stockResult.reason))}`);
  }

  const state = capabilities.length ? "connected" : "error";
  const detail = capabilities.length
    ? problems.length
      ? `Connected. Could not read: ${problems.join("; ")}.`
      : "Connected."
    : `Connected, but nothing could be read: ${problems.join("; ")}.`;

  return {
    connection: ebayConnection(state as SourceConnection["state"], plain(detail), capabilities),
    messages,
    orders,
    toShip,
    lowStock,
  };
}

/** Reads Whatnot: orders only. Whatnot's API has no buyer-message inbox. */
export async function readWhatnot(options: ReadOptions = {}): Promise<{
  connection: SourceConnection;
  orders: OrderRecord[];
  toShip: OrderRecord[];
}> {
  const env = options.env || process.env;
  if (!whatnotConfigured(env)) {
    return {
      connection: whatnotConnection("not_connected", "Whatnot is not connected on this server."),
      orders: [],
      toShip: [],
    };
  }
  try {
    const orders = await fetchWhatnotOrders({
      fetchImpl: options.fetchImpl,
      env,
      limit: options.orderLimit ?? 50,
    });
    const toShip = orders.filter((order) => order.needsShipping);
    return {
      connection: whatnotConnection("connected", `Connected. ${WHATNOT_NO_MESSAGES}`),
      orders,
      toShip,
    };
  } catch (error: any) {
    return {
      connection: whatnotConnection("error", `Whatnot did not answer: ${plain(String(error?.message || error)).slice(0, 160)}`),
      orders: [],
      toShip: [],
    };
  }
}

/** Reads the mailbox. */
export async function readEmail(options: ReadOptions = {}): Promise<{
  connection: SourceConnection;
  messages: BuyerMessage[];
}> {
  const env = options.env || process.env;
  const settings = readMailSettings(env);
  if (!settings) {
    return {
      connection: emailConnection("not_connected", "Email is not connected on this server."),
      messages: [],
    };
  }
  const result = await fetchMailMessages({
    settings,
    env,
    fetchImpl: options.fetchImpl,
    limit: options.messageLimit ?? 40,
  });
  if (result.error) {
    return { connection: emailConnection("error", plain(result.error)), messages: [] };
  }
  // Each email is filed under the store it came from, so the morning list
  // names the store rather than only saying "email".
  const messages = result.messages.map((message) => {
    const filed = attributeEmail({
      id: message.id,
      from: message.from,
      subject: message.subject,
      body: message.body,
      links: message.links || [],
      receivedAt: message.receivedAt,
      unread: message.unread,
    });
    return {
      ...message,
      source: filed.store,
      conversationId: filed.conversationId,
      buyer: filed.buyer || null,
      listingId: filed.listingId,
      itemTitle: filed.itemTitle,
      openUrl: filed.openUrl,
      kind: filed.kind,
      via: "email" as const,
    };
  });
  return {
    connection: emailConnection("connected", `Connected. ${result.messages.length} recent message(s) read.`),
    messages,
  };
}

/** Reads every source and puts the results in one place. */
export async function readAllSources(options: ReadOptions = {}): Promise<SourceBundle & { toShip: OrderRecord[] }> {
  const [ebay, whatnot, email] = await Promise.all([readEbay(options), readWhatnot(options), readEmail(options)]);

  const seen = new Set<string>();
  const messages: BuyerMessage[] = [];
  for (const message of [...ebay.messages, ...email.messages]) {
    if (seen.has(message.id)) continue;
    seen.add(message.id);
    messages.push(message);
  }
  messages.sort((a, b) => Date.parse(b.receivedAt || "0") - Date.parse(a.receivedAt || "0"));

  const orderSeen = new Set<string>();
  const orders: OrderRecord[] = [];
  for (const order of [...ebay.orders, ...whatnot.orders]) {
    if (orderSeen.has(order.id)) continue;
    orderSeen.add(order.id);
    orders.push(order);
  }
  orders.sort((a, b) => Date.parse(b.placedAt || "0") - Date.parse(a.placedAt || "0"));

  const shipSeen = new Set<string>();
  const toShip: OrderRecord[] = [];
  for (const order of [...ebay.toShip, ...whatnot.toShip]) {
    if (shipSeen.has(order.id)) continue;
    shipSeen.add(order.id);
    toShip.push(order);
  }
  toShip.sort((a, b) => Date.parse(a.placedAt || "0") - Date.parse(b.placedAt || "0"));

  return {
    connections: [ebay.connection, whatnot.connection, email.connection],
    messages,
    orders,
    toShip,
    lowStock: ebay.lowStock,
  };
}

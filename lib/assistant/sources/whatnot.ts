// lib/assistant/sources/whatnot.ts
// Reads real Whatnot orders and real Whatnot shipments.
//
// Whatnot's Seller API v2 does not carry buyer messages at all (it covers
// orders, shipments, products, shows and reports — there is no inbox
// endpoint). The page says so plainly instead of pretending there are no
// messages, or making some up.
//
// The token comes from the app's own Whatnot connector
// (lib/channels/WhatnotConnector.js), so there is one Whatnot login here.

import { OrderRecordSchema, type OrderRecord, type SourceConnection } from "../types";

type FetchLike = (url: string, init?: Record<string, any>) => Promise<any>;

const TIMEOUT_MS = 20_000;

function trimmed(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function amountOf(money: any): number | null {
  const value = Number(money?.amount);
  return Number.isFinite(value) ? value : null;
}

/** True when the server has a Whatnot token to work with. */
export function whatnotConfigured(env: Record<string, string | undefined> = process.env) {
  return Boolean(trimmed(env.WHATNOT_API_TOKEN));
}

async function whatnotGet(
  path: string,
  options: { fetchImpl?: FetchLike; env?: Record<string, string | undefined>; query?: Record<string, string | number | boolean> } = {},
) {
  const fetchImpl = options.fetchImpl || (globalThis.fetch as FetchLike);
  const env = options.env || process.env;
  const token = trimmed(env.WHATNOT_API_TOKEN);
  const base = "https://api.whatnot.com/seller-api/rest/v2";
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
    const detail = json?.detail || json?.title || json?.message || String(text).slice(0, 160);
    const error: any = new Error(`Whatnot ${path} failed (${res.status}): ${detail}`);
    error.status = res.status;
    throw error;
  }
  return json;
}

/** Reads every page of a Whatnot list endpoint (it uses a cursor, not an offset). */
export async function whatnotListAll(
  path: string,
  options: {
    fetchImpl?: FetchLike;
    env?: Record<string, string | undefined>;
    limit?: number;
    maxPages?: number;
    query?: Record<string, string | number | boolean>;
  } = {},
): Promise<any[]> {
  const limit = options.limit ?? 50;
  const maxPages = options.maxPages ?? 4;
  const rows: any[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < maxPages; page += 1) {
    const json = await whatnotGet(path, {
      fetchImpl: options.fetchImpl,
      env: options.env,
      query: { ...(options.query || {}), limit, ...(cursor ? { cursor } : {}) },
    });
    const data = Array.isArray(json?.data) ? json.data : [];
    rows.push(...data);
    cursor = trimmed(json?.next_cursor) || null;
    if (!cursor || !data.length) break;
  }
  return rows;
}

/** Turns one Whatnot order into an order record. */
export function normalizeWhatnotOrder(order: any): OrderRecord | null {
  if (!order || typeof order !== "object") return null;
  const id = trimmed(order.id);
  if (!id) return null;
  const status = trimmed(order.status) || "unknown";
  const total = order.amounts?.total;
  return OrderRecordSchema.parse({
    id: `whatnot:${id}`,
    source: "whatnot",
    status,
    buyer: trimmed(order.buyer?.username) || trimmed(order.buyer?.display_name) || "",
    itemTitle: "(see order)",
    itemCount: 0,
    total: amountOf(total),
    currency: trimmed(total?.currency) || "USD",
    placedAt: trimmed(order.created_at) || "",
    shipBy: null,
    trackingNumber: null,
    needsShipping: status === "pending_fulfillment",
  });
}

/** Real Whatnot orders, newest first. */
export async function fetchWhatnotOrders(options: {
  fetchImpl?: FetchLike;
  env?: Record<string, string | undefined>;
  limit?: number;
} = {}): Promise<OrderRecord[]> {
  const rows = await whatnotListAll("/orders", {
    fetchImpl: options.fetchImpl,
    env: options.env,
    limit: options.limit ?? 50,
    maxPages: 2,
    query: { reverse: true },
  });
  const orders = rows.map(normalizeWhatnotOrder).filter((order): order is OrderRecord => Boolean(order));
  // Fill in the item names with the real line items for the recent ones.
  const recent = orders.slice(0, 12);
  await Promise.all(
    recent.map(async (order) => {
      const rawId = order.id.replace(/^whatnot:/, "");
      try {
        const items = await whatnotListAll(`/orders/${encodeURIComponent(rawId)}/items`, {
          fetchImpl: options.fetchImpl,
          env: options.env,
          limit: 50,
          maxPages: 1,
        });
        const titles = items
          .map((item: any) => trimmed(item?.purchased_item?.title))
          .filter(Boolean);
        const count = items.reduce((sum: number, item: any) => sum + Math.max(1, Number(item?.quantity || 1)), 0);
        if (titles.length) {
          order.itemTitle = titles.join(", ").slice(0, 200);
          order.itemCount = count || titles.length;
        }
      } catch {
        // Keep the order without a line-item name; the order id is still real.
      }
    }),
  );
  return orders;
}

/** Real Whatnot shipments, so the owner can see what is already on its way. */
export async function fetchWhatnotShipments(options: {
  fetchImpl?: FetchLike;
  env?: Record<string, string | undefined>;
  limit?: number;
} = {}): Promise<any[]> {
  return whatnotListAll("/shipments", {
    fetchImpl: options.fetchImpl,
    env: options.env,
    limit: options.limit ?? 50,
    maxPages: 2,
    query: { reverse: true },
  });
}

/**
 * Whatnot's column in the connections table. The "messages" gap is real and
 * is reported as such.
 */
export function whatnotConnection(state: SourceConnection["state"], detail: string): SourceConnection {
  const capabilities: SourceConnection["capabilities"] = state === "connected" ? ["orders", "inventory"] : [];
  return {
    source: "whatnot",
    label: "Whatnot",
    state,
    detail,
    capabilities,
    missing: state === "connected" ? ["messages"] : ["messages", "orders", "inventory"],
    checkedAt: new Date().toISOString(),
  };
}

/** The words the page shows when Whatnot has no buyer-message API. */
export const WHATNOT_NO_MESSAGES =
  "Whatnot's Seller API does not carry buyer messages. Orders and shipments are read; chats are not.";

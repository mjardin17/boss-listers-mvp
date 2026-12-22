// lib/assistant/orderMatch.ts
// The real order behind a buyer message, and the plain facts a reply uses.
// Moved here so the Morning Run reply drafts and the Inbox draft route share
// one matcher instead of two that drift apart.
import type { OrderRecord } from "./types";

function trimmed(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

/** Finds the real order this message is about, if we have one. */
export function matchOrder(message: any, orders: OrderRecord[]): OrderRecord | null {
  const orderId = trimmed(message?.orderId);
  if (orderId) {
    const exact = orders.find((order) => order.id === orderId || order.id.endsWith(`:${orderId}`));
    if (exact) return exact;
  }
  const buyer = trimmed(message?.from).toLowerCase();
  if (!buyer) return null;
  const byBuyer = orders.find((order) => order.buyer && order.buyer.toLowerCase() === buyer);
  return byBuyer || null;
}

/** One line of order status for a reply's facts, or "" when there is no order. */
export function orderFacts(order: OrderRecord | null): string {
  if (!order) return "";
  const parts = [`Order status: ${order.status}`];
  if (order.needsShipping) parts.push("paid and waiting to ship");
  else if (order.trackingNumber) parts.push(`tracking ${order.trackingNumber}`);
  if (order.shipBy) parts.push(`ship by ${order.shipBy}`);
  if (order.itemCount) parts.push(`${order.itemCount} item${order.itemCount === 1 ? "" : "s"}`);
  return parts.join("; ");
}

/** One line of listing facts from the saved stock row, or "" when unknown. */
export function stockFacts(item: any): string {
  const price = Number(item?.price);
  const quantity = Number(item?.quantity);
  if (!item || !item.title) return "";
  const parts = [`Saved listing: ${item.title}`];
  if (Number.isFinite(price) && price > 0) parts.push(`listed at $${price.toFixed(2)}`);
  if (item.condition) parts.push(`condition ${item.condition}`);
  if (Number.isFinite(quantity)) parts.push(`${quantity} in stock`);
  if (item.shipping_type === "flat" && Number(item.shipping_cost) >= 0) {
    parts.push(`buyer pays $${Number(item.shipping_cost).toFixed(2)} shipping`);
  } else if (item.shipping_type === "free") {
    parts.push("free shipping to the buyer");
  }
  return parts.join("; ");
}

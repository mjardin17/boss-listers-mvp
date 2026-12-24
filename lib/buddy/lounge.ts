// Shared, tenant-scoped Buddy Lounge summaries, proposals, and confirmed mutations.
// This adapts the existing intake queue; it never creates a second queue or publishes listings.
import type { IntakeItem, IntakeStage } from "../intake/store";
const { findBlockedListing } = require("../listingGuards");

function isBlockedIntakeItem(item: IntakeItem): boolean {
  return Boolean(
    findBlockedListing({
      title: item.draft?.title,
      sku: item.sku || item.id,
      description: item.draft?.description,
      condition: item.draft?.condition,
      metadata: {
        brand: item.draft?.brand,
        category: item.draft?.category,
        card: item.draft?.card,
        specifics: item.draft?.specifics,
      },
    }),
  );
}

export type LoungeOperation = "approve" | "reject" | "move" | "price";
export type LoungeProposal = {
  type: "lounge_action";
  operation: LoungeOperation;
  intakeId: string;
  title: string;
  summary: string;
  toStage?: IntakeStage;
  toPrice?: number;
};
const STAGES: IntakeStage[] = ["identify", "listing", "price", "draft", "review"];
const TERMINAL = ["approved", "rejected"];

export function loungeSummary(items: IntakeItem[]) {
  const byStage: Record<string, number> = {};
  const byStatus: Record<string, number> = {};
  for (const item of items) {
    byStage[item.stage] = (byStage[item.stage] || 0) + 1;
    byStatus[item.status] = (byStatus[item.status] || 0) + 1;
  }
  const waitingOnJosh = items.filter((item) => item.status === "needs_ok" || item.status === "stuck").map((item) => ({
    id: item.id, title: item.draft?.title || "Untitled item", stage: item.stage, status: item.status,
    price: item.price?.suggested ?? null,
  }));
  return { total: items.length, byStage, byStatus, waitingOnJosh };
}

export function searchLoungeItems(items: IntakeItem[], query: unknown, limit = 10) {
  const words = String(query || "").toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  return items.filter((item) => words.every((word) => `${item.draft?.title || ""} ${item.id} ${item.sku || ""}`.toLowerCase().includes(word)))
    .slice(0, Math.max(1, Math.min(Number(limit) || 10, 25)))
    .map((item) => ({ id: item.id, title: item.draft?.title || "Untitled item", stage: item.stage, status: item.status,
      price: item.price?.suggested ?? null, error: item.error || null }));
}

export function proposeLoungeAction(item: IntakeItem | null, operation: unknown, values: { stage?: unknown; price?: unknown } = {}): { action?: LoungeProposal; error?: string } {
  if (!item) return { error: "I could not find that Lounge item." };
  const op = String(operation || "") as LoungeOperation;
  const title = item.draft?.title || "Untitled item";
  if (TERMINAL.includes(item.status)) return { error: `${title} is already ${item.status}.` };
  if (op === "approve") {
    if (isBlockedIntakeItem(item)) return { error: "This item can't be listed or posted from Boss Listers." };
    if (item.status !== "needs_ok") return { error: `${title} is not waiting for your OK.` };
    return { action: { type: "lounge_action", operation: op, intakeId: item.id, title, summary: item.stage === "review" ? `Approve “${title}” in the Lounge. This only approves its saved draft; it will not go live.` : `Approve the current step for “${title}” and send it back through the Lounge. It will not go live.` } };
  }
  if (op === "reject") return { action: { type: "lounge_action", operation: op, intakeId: item.id, title, summary: `Reject “${title}” in the Lounge. No listing will be created or posted.` } };
  if (op === "move") {
    const stage = String(values.stage || "") as IntakeStage;
    if (!STAGES.includes(stage) || stage === "review") return { error: `Choose a Lounge step: ${STAGES.slice(0, -1).join(", ")}.` };
    return { action: { type: "lounge_action", operation: op, intakeId: item.id, title, toStage: stage, summary: `Move “${title}” to the ${stage} step in the Lounge.` } };
  }
  if (op === "price") {
    if (values.price == null || String(values.price).trim() === "") return { error: "Tell me the exact price you want to set." };
    const price = Number(values.price);
    if (!Number.isFinite(price) || price < 0 || price > 10000000) return { error: "Give me a real price from $0 to $10,000,000." };
    const toPrice = Math.round(price * 100) / 100;
    return { action: { type: "lounge_action", operation: op, intakeId: item.id, title, toPrice, summary: `Set the Lounge price for “${title}” to $${toPrice.toFixed(2)}. This changes only the private draft, not a live listing.` } };
  }
  return { error: "I can approve, reject, move, or price a Lounge item." };
}

/** Rechecks the tenant's live item on confirmation; callers supply the existing intake store updater. */
export function applyLoungeAction(item: IntakeItem | null, action: LoungeProposal, update: (change: Partial<IntakeItem>) => IntakeItem | null) {
  if (!item || item.id !== action.intakeId) return { ok: false, message: "Lounge item not found." };
  if (TERMINAL.includes(item.status)) return { ok: false, message: "That Lounge item is already finished; nothing changed." };
  const title = item.draft?.title || "Untitled item";
  if (action.operation === "approve") {
    if (isBlockedIntakeItem(item)) return { ok: false, message: "This item can't be listed or posted from Boss Listers." };
    if (item.status !== "needs_ok") return { ok: false, message: "That item is no longer waiting for your OK. Nothing changed." };
    const finished = item.stage === "review";
    const updated = update({ status: finished ? "approved" : "queued", error: null,
      log: [...item.log, { at: new Date().toISOString(), boss: "Josh via Buddy", text: finished ? "Approved in Buddy chat. Draft stays off until you post it." : "Approved in Buddy chat; sent back through the Lounge." }] });
    return updated ? { ok: true, message: finished ? `Approved “${title}”. Its draft stays private; nothing was posted.` : `Approved “${title}” and returned it to the Lounge queue.` } : { ok: false, message: "Could not update that Lounge item." };
  }
  if (action.operation === "reject") {
    const updated = update({ status: "rejected", error: null,
      log: [...item.log, { at: new Date().toISOString(), boss: "Josh via Buddy", text: "Rejected in Buddy chat." }] });
    return updated ? { ok: true, message: `Rejected “${title}” in the Lounge. Nothing was posted.` } : { ok: false, message: "Could not update that Lounge item." };
  }
  if (action.operation === "move") {
    if (!STAGES.includes(action.toStage as IntakeStage) || action.toStage === "review") return { ok: false, message: "That Lounge step is not allowed." };
    const updated = update({ stage: action.toStage, status: "queued", error: null,
      log: [...item.log, { at: new Date().toISOString(), boss: "Josh via Buddy", text: `Moved to ${action.toStage} step.` }] });
    return updated ? { ok: true, message: `Moved “${title}” to ${action.toStage} in the Lounge.` } : { ok: false, message: "Could not update that Lounge item." };
  }
  if (action.operation === "price") {
    const price = Number(action.toPrice);
    if (!Number.isFinite(price) || price < 0 || price > 10000000) return { ok: false, message: "That price is not valid." };
    const updated = update({ manualPrice: price, price: { suggested: price, basis: item.price?.basis || "none", note: "Set by Josh in Buddy chat.", grades: item.price?.grades },
      log: [...item.log, { at: new Date().toISOString(), boss: "Josh via Buddy", text: `Set private Lounge draft price to $${price.toFixed(2)}.` }] });
    return updated ? { ok: true, message: `Set the private Lounge price for “${title}” to $${price.toFixed(2)}. Nothing was posted.` } : { ok: false, message: "Could not update that Lounge item." };
  }
  return { ok: false, message: "Unknown Lounge action." };
}

export function loungeUpdates(items: IntakeItem[], since: number) {
  return items.filter((item) => Date.parse(item.updatedAt) > since && (item.status === "needs_ok" || item.status === "stuck" || item.stage === "review"))
    .map((item) => ({ id: item.id, title: item.draft?.title || "Untitled item", stage: item.stage, status: item.status,
      updatedAt: item.updatedAt, kind: item.stage === "review" ? "finished" : "needs_me" }));
}

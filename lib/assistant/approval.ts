// lib/assistant/approval.ts
// The OK button.
//
// The assistant may read everything and write drafts into this app's own
// store. The one thing it must never do on its own is talk to a buyer or
// change a listing. So every outgoing action goes through here first.
//
// A send needs all three of:
//   1. a draft the owner approved,
//   2. the words still being exactly the approved words, and
//   3. the owner pressing the button (the confirmation word below).

import type { ReplyDraft } from "./types";

/** The word the OK button carries. It is checked on the server, not the page. */
export const SEND_CONFIRMATION = "SEND";

/** The word the approve button carries. */
export const APPROVE_CONFIRMATION = "APPROVE";

export type ApprovalCheck = { ok: true } | { ok: false; reason: string };

function normalize(text: unknown) {
  return String(text ?? "")
    .replace(/\r\n/g, "\n")
    .trim();
}

/** True when the two texts say the same thing. */
export function sameWords(a: string, b: string) {
  return normalize(a) === normalize(b);
}

/**
 * Checks that a draft may be sent right now. Returns the reason when it may
 * not, so the page can say it in plain words.
 */
export function checkSendAllowed(draft: ReplyDraft | null, body: string, confirmation: string): ApprovalCheck {
  if (!draft) return { ok: false, reason: "That reply is no longer here." };
  if (confirmation !== SEND_CONFIRMATION) {
    return { ok: false, reason: "Sending needs the OK button." };
  }
  if (draft.status === "sent") return { ok: false, reason: "This reply was already sent." };
  if (draft.status === "discarded") return { ok: false, reason: "This reply was thrown away." };
  if (draft.status !== "approved") {
    return { ok: false, reason: "Approve the reply first, then press OK to send it." };
  }
  if (!draft.approvedBody) return { ok: false, reason: "This reply was never approved." };
  if (!sameWords(draft.approvedBody, body)) {
    return { ok: false, reason: "The words changed since you approved them. Approve again, then send." };
  }
  if (!normalize(body)) return { ok: false, reason: "There is nothing to send." };
  return { ok: true };
}

/** Checks that a draft may be approved. */
export function checkApproveAllowed(draft: ReplyDraft | null, body: string): ApprovalCheck {
  if (!draft) return { ok: false, reason: "That reply is no longer here." };
  if (draft.status === "sent") return { ok: false, reason: "This reply was already sent." };
  if (!normalize(body)) return { ok: false, reason: "There is nothing to approve." };
  return { ok: true };
}

/**
 * Checks a draft for numbers that are not in the facts the assistant was
 * given. A reply that mentions a price or a date we never saw gets flagged,
 * so the owner can look before sending.
 */
export function findUnknownNumbers(text: string, knownFacts: string): string[] {
  const body = String(text || "");
  const known = new Set((String(knownFacts || "").match(/\d+(?:\.\d+)?/g) || []).map((value) => value.replace(/\.0+$/, "")));
  const found = new Set<string>();
  for (const raw of body.match(/\d+(?:\.\d+)?/g) || []) {
    const value = raw.replace(/\.0+$/, "");
    if (!known.has(value)) found.add(raw);
  }
  return [...found];
}

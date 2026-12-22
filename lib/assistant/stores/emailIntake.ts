// lib/assistant/stores/emailIntake.ts
// Turns a notification email into a filed conversation.
//
// Stores with no message API still email the owner when a buyer writes, makes
// an offer or buys something. This reads those emails and works out which
// store they are from, who the buyer is, which item it is about, and where
// to open the chat on the site.
//
// It is plain text work — no AI, so it cannot invent a store or a buyer.

import type { ConversationKind, StoreId } from "../types";
import { STORES, type StoreDefinition } from "./registry";

export type EmailIntakeInput = {
  from: string;
  subject: string;
  body: string;
  /** Any links found in the email. */
  links?: string[];
};

export type EmailIntakeResult = {
  store: StoreId;
  /** How sure we are about the store. */
  confidence: "high" | "medium" | "low";
  buyer: string;
  itemTitle: string | null;
  itemSku: string | null;
  listingId: string | null;
  openUrl: string | null;
  kind: ConversationKind;
};

function trimmed(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * The parts of a From header a rule may match against.
 *
 * A header can be "Etsy <order@etsy.com>" or just "order@etsy.com", so the
 * address is pulled out on its own. Without this, a rule that ends with "$"
 * would never match a header that has a display name in front of it.
 */
export function fromCandidates(from: string): string[] {
  const value = trimmed(from);
  if (!value) return [];
  const candidates = [value];
  const angle = value.match(/<([^>]+)>/);
  if (angle && angle[1]) candidates.push(trimmed(angle[1]));
  const bare = value.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
  if (bare && bare[0]) candidates.push(bare[0]);
  return [...new Set(candidates.filter(Boolean))];
}

/** Scores one store's rules against an email. Higher means a better match. */
export function scoreStore(store: StoreDefinition, input: EmailIntakeInput): number {
  const senders = fromCandidates(input.from);
  const subject = trimmed(input.subject);
  const body = trimmed(input.body);
  let score = 0;
  for (const rule of store.emailRules) {
    if (rule.from?.some((pattern) => senders.some((sender) => pattern.test(sender)))) score += 3;
    if (rule.subject?.some((pattern) => pattern.test(subject))) score += 2;
    if (rule.body?.some((pattern) => pattern.test(body))) score += 1;
  }
  return score;
}

/**
 * Some stores share an email domain. These rules say which one it really is
 * when the wording points one way.
 */
const DISAMBIGUATION: { store: StoreId; when: RegExp[]; over: StoreId[] }[] = [
  { store: "facebook_marketplace", when: [/marketplace/i], over: ["facebook_page"] },
  { store: "instagram", when: [/instagram/i], over: ["facebook_page", "facebook_marketplace"] },
  { store: "facebook_page", when: [/messenger|your page|page name/i], over: ["facebook_marketplace"] },
  { store: "amazon", when: [/amazon|order id|asin/i], over: ["storefront"] },
];

/** Works out which store an email came from. */
export function detectStore(input: EmailIntakeInput): { store: StoreId; confidence: EmailIntakeResult["confidence"] } {
  const scored = STORES.map((store) => ({ store: store.id, score: scoreStore(store, input) })).sort(
    (a, b) => b.score - a.score,
  );
  const best = scored[0];
  if (!best || best.score <= 0) return { store: "email", confidence: "low" };

  let winner = best.store;
  for (const rule of DISAMBIGUATION) {
    if (rule.over.includes(winner) && rule.when.some((pattern) => pattern.test(input.subject) || pattern.test(input.body))) {
      winner = rule.store;
      break;
    }
  }
  const confidence = best.score >= 4 ? "high" : best.score >= 2 ? "medium" : "low";
  return { store: winner, confidence };
}

/** The buyer's name, when the email names one. */
export function extractBuyer(input: EmailIntakeInput): string {
  const body = trimmed(input.body);
  const subject = trimmed(input.subject);

  const patterns = [
    /^(?:hi|hello|hey|dear)\s+([A-Z][\w'.-]*(?:\s+[A-Z][\w'.-]*){0,2})[!,.\n]/im,
    /(?:new message from|message from|has sent you a message from|wrote you)\s+([A-Za-z][\w'.-]*(?:\s+[A-Za-z][\w'.-]*){0,2})/i,
    /^(?:from|buyer|user|sender)\s*:\s*([^\n<]{2,60})$/im,
    /buyer\s+([A-Za-z][\w'.-]*(?:\s+[A-Za-z][\w'.-]*){0,2})\s+(?:sent|asked|wrote|would like)/i,
    /<([A-Za-z][\w.+-]+@[A-Za-z0-9.-]+)>/,
  ];
  for (const pattern of patterns) {
    const match = body.match(pattern) || subject.match(pattern);
    if (match && match[1]) {
      const value = trimmed(match[1]).replace(/\s+/g, " ").slice(0, 60);
      if (value && !/^(etsy|amazon|ebay|whatnot|poshmark|depop|mercari|bonanza|facebook|instagram|tiktok|shopify|notification|alerts?)$/i.test(value)) {
        return value;
      }
    }
  }
  return "";
}

/** The listing or item id, when the email gives one. */
export function extractListingId(text: string): string | null {
  const patterns = [
    /\bitm\/(\d{9,15})/i,
    /\blisting\/(\d{6,12})/i,
    /\bitem\/([\w-]{6,30})/i,
    /\blisting\s*(?:id|number|#)\s*[:#]?\s*(\d{5,15})/i,
    /\bitem\s*(?:id|number|#)\s*[:#]?\s*(\d{5,15})/i,
    /\border\s*(?:id|number|#)\s*[:#]?\s*([\w-]{4,30})/i,
    /\bASIN\s*[:#]?\s*(B0[A-Z0-9]{8})/i,
  ];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match && match[1]) return match[1];
  }
  return null;
}

/** The item title, when the email names one. */
export function extractItemTitle(input: EmailIntakeInput): string | null {
  const body = trimmed(input.body);
  const patterns = [
    /\b(?:item|listing|product|title)\s*[:\-]\s*([^\n]{2,120})/i,
    /\babout\s+([^\n]{3,120})/i,
    /\bregarding\s+([^\n]{3,120})/i,
    /<[^>]+>\s*(?:asked about|is interested in|wants)\s+([^\n]{3,120})/i,
  ];
  for (const pattern of patterns) {
    const match = body.match(pattern);
    if (match && match[1]) {
      const value = trimmed(match[1]).replace(/\s+/g, " ").slice(0, 160);
      if (value) return value;
    }
  }
  return null;
}

/** The link that opens the chat on the store's own site. */
export function extractOpenUrl(input: EmailIntakeInput, store: StoreId): string | null {
  const links = (input.links || []).map(trimmed).filter(Boolean);
  const domainHints: Record<string, RegExp> = {
    ebay: /ebay\.(com|co\.uk|de|ca|com\.au)/i,
    etsy: /etsy\.com/i,
    whatnot: /whatnot\.com/i,
    mercari: /mercari\.com/i,
    poshmark: /poshmark\.com/i,
    depop: /depop\.com/i,
    facebook_marketplace: /facebook\.com\/marketplace|facebookmail/i,
    facebook_page: /facebook\.com\/messages|facebookmail/i,
    instagram: /instagram\.com/i,
    tiktok_shop: /tiktok\.com/i,
    bonanza: /bonanza\.com/i,
    amazon: /amazon\.(com|co\.uk|de|ca)|marketplace\.amazon/i,
    shopify: /myshopify\.com|shopify\.com/i,
    storefront: /jardinsoutpost/i,
    email: /./,
  };
  const hint = domainHints[store];
  const match = links.find((link) => hint.test(link));
  return match || null;
}

/** What the conversation is about. */
export function detectKind(subject: string, body: string): ConversationKind {
  const text = `${subject} ${body}`;
  if (/\bcounter[ -]?offer|countered your offer/i.test(text)) return "counter_offer";
  if (/\brefund|send it back|return (?:it|the item)|return request/i.test(text)) return "return";
  if (/\boffer\b|make an offer|new offer/i.test(text)) return "offer";
  if (/\bproblem|issue|damaged|broken|not working|wrong item|complaint|dispute/i.test(text)) return "problem";
  if (/\bship(?:ping)? by|will ship|tracking (?:number|code)|dispatched|you promised/i.test(text)) return "promise";
  if (/\border|paid|purchase|receipt|you bought|someone bought|your sale/i.test(text)) return "order";
  if (/\?/.test(text)) return "question";
  return "other";
}

/** Reads one email and works out where it belongs. */
export function classifyEmail(input: EmailIntakeInput): EmailIntakeResult {
  const detected = detectStore(input);
  const body = trimmed(input.body);
  const subject = trimmed(input.subject);
  const links = input.links || [];
  const text = `${subject}\n${body}\n${links.join(" ")}`;

  return {
    store: detected.store,
    confidence: detected.confidence,
    buyer: extractBuyer(input),
    itemTitle: extractItemTitle(input),
    itemSku: null,
    listingId: extractListingId(text),
    openUrl: extractOpenUrl(input, detected.store),
    kind: detectKind(subject, body),
  };
}

/**
 * Files a mailbox message under the store it belongs to.
 *
 * A plain email that does not come from any store stays as "email", so it
 * still shows in the inbox — but as a normal email, not as a fake store.
 */
export function attributeEmail(input: {
  id: string;
  from: string;
  subject: string;
  body: string;
  links: string[];
  receivedAt: string;
  unread: boolean;
}): {
  store: StoreId;
  confidence: EmailIntakeResult["confidence"];
  buyer: string;
  itemTitle: string | null;
  listingId: string | null;
  openUrl: string | null;
  kind: ConversationKind;
  conversationId: string | null;
} {
  const result = classifyEmail({
    from: input.from,
    subject: input.subject,
    body: input.body,
    links: input.links,
  });
  const buyer = result.buyer;
  // The conversation is the buyer plus the item, so a second email about the
  // same item lands in the same thread. When there is no item, the subject
  // is used instead, so two different questions stay apart.
  const subject = trimmed(input.subject)
    .toLowerCase()
    .replace(/^(re|fwd|fw):\s*/g, "")
    .slice(0, 60);
  const item = (result.listingId || result.itemTitle || subject || "general").toLowerCase();
  const thread = [result.store, buyerKeyOf(buyer, input.from), item].join(":");
  return {
    store: result.store,
    confidence: result.confidence,
    buyer,
    itemTitle: result.itemTitle,
    listingId: result.listingId,
    openUrl: result.openUrl,
    kind: result.kind,
    conversationId: result.store === "email" ? null : `email:${thread}`,
  };
}

/** A stable key for a buyer, used to join threads. */
export function buyerKeyOf(name: string, fallback?: string): string {
  const clean = String(name || "").trim().toLowerCase().replace(/\s+/g, " ");
  if (!clean) return String(fallback || "unknown").trim().toLowerCase().replace(/[^a-z0-9@._+-]/g, "") || "unknown";
  return clean.replace(/[^a-z0-9@._+-]/g, "");
}

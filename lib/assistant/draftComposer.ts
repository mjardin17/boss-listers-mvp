// lib/assistant/draftComposer.ts
// Writes a reply to a buyer's message, in the owner's own voice.
//
// The model only ever sees facts that came from a real account. It is told
// to ask rather than guess. The answer is checked with Zod before it is
// shown, and it is saved as a draft — nothing is sent here.

import { generateReply, type ProviderOptions } from "./providerRouter";
import { buildVoiceInstructions } from "./voiceProfile";
import type { AiReply, BuyerMessage, OrderRecord, VoiceProfile } from "./types";

export type DraftInput = {
  message: BuyerMessage;
  order?: OrderRecord | null;
  voice?: VoiceProfile | null;
  /** Any extra real facts the owner has on file for this buyer. */
  extraFacts?: string;
};

/** The facts the model is allowed to use, as plain text. */
export function buildFactsText(input: DraftInput): string {
  const lines: string[] = [];
  const { message, order } = input;
  if (message.subject) lines.push(`Subject: ${message.subject}`);
  if (message.from) lines.push(`Buyer: ${message.from}`);
  if (order) {
    lines.push(`Order id: ${order.id.replace(/^[a-z]+:/, "")}`);
    lines.push(`Order status: ${order.status}`);
    if (order.itemTitle) lines.push(`Item: ${order.itemTitle}`);
    if (order.itemCount) lines.push(`Items: ${order.itemCount}`);
    if (order.total != null) lines.push(`Total paid: ${order.total} ${order.currency}`);
    if (order.placedAt) lines.push(`Placed: ${order.placedAt}`);
    if (order.shipBy) lines.push(`Must ship by: ${order.shipBy}`);
    if (order.trackingNumber) lines.push(`Tracking: ${order.trackingNumber}`);
  }
  if (input.extraFacts) lines.push(`Notes: ${input.extraFacts}`);
  return lines.join("\n");
}

export function buildSystemPrompt(voice?: VoiceProfile | null): string {
  return [
    "You write replies to buyers for Jardins Outpost, a resale business.",
    "You answer only the question the buyer asked, and you keep it short.",
    "You may only use facts that were given to you. If a fact you need is missing, ask the buyer for it. Never guess a price, a date, a tracking number or what was promised before.",
    "You never promise anything on your own: no discounts, no ship dates, no refunds.",
    "You never mention that you are an AI.",
    buildVoiceInstructions(voice || null),
    'Answer with JSON only: {"subject": "the reply subject", "body": "the reply text"}.',
  ].join("\n");
}

export function buildUserPrompt(input: DraftInput): string {
  const facts = buildFactsText(input);
  return [
    "Buyer's message:",
    input.message.body,
    "",
    "What we know for certain:",
    facts || "(nothing else is on file for this buyer)",
    "",
    "Write the reply.",
  ].join("\n");
}

/**
 * Writes the reply. Returns the reply, which provider wrote it, and the
 * facts used, so the page can flag any number that is not in the facts.
 */
export async function composeDraft(
  input: DraftInput,
  options: ProviderOptions = {},
): Promise<{ reply: AiReply; provider: string; model: string; facts: string; skipped?: { provider: string; reason: string }[] }> {
  const result = await generateReply(
    {
      system: buildSystemPrompt(input.voice),
      prompt: buildUserPrompt(input),
      temperature: 0.5,
      maxTokens: 700,
    },
    options,
  );
  return {
    reply: result.reply,
    provider: result.provider,
    model: result.model,
    facts: buildFactsText(input),
    ...(result.skipped ? { skipped: result.skipped } : {}),
  };
}

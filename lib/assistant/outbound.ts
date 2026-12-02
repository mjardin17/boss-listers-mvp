// lib/assistant/outbound.ts
// The only place the assistant talks to the outside world.
//
// Every function here is called after the owner pressed OK on the reply
// (see lib/assistant/approval.ts). Nothing here is called while a draft is
// still being written.

import { sendEbayMessage } from "./sources/ebay";
import { readMailSettings } from "./sources/email";
import type { ReplyDraft } from "./types";

export type SendResult = {
  ok: boolean;
  detail: string;
  messageId: string | null;
};

function trimmed(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

/** The address a reply comes from, for the email path. */
export function addressOf(value: string): string {
  const match = String(value || "").match(/<([^>]+)>/);
  return trimmed(match ? match[1] : value);
}

/** Sends a reply on eBay. */
export async function sendEbayReply(
  draft: ReplyDraft,
  body: string,
  options: { token: string; fetchImpl?: (url: string, init?: Record<string, any>) => Promise<any>; env?: Record<string, string | undefined> } = { token: "" },
): Promise<SendResult> {
  if (!draft.conversationId) {
    return { ok: false, detail: "This reply has no eBay conversation to go back to.", messageId: null };
  }
  try {
    const result = await sendEbayMessage({
      token: options.token,
      conversationId: draft.conversationId,
      body,
      subject: draft.subject,
      fetchImpl: options.fetchImpl,
      env: options.env,
    });
    return { ok: result.ok, detail: result.detail, messageId: result.messageId };
  } catch (error: any) {
    return { ok: false, detail: `eBay did not send it: ${String(error?.message || error).slice(0, 160)}`, messageId: null };
  }
}

/** Sends a reply by email. */
export async function sendEmailReply(
  draft: ReplyDraft,
  body: string,
  options: { env?: Record<string, string | undefined> } = {},
): Promise<SendResult> {
  const env = options.env || process.env;
  const settings = readMailSettings(env);
  if (!settings) {
    return { ok: false, detail: "Email is not connected on this server, so the reply was not sent.", messageId: null };
  }
  const to = addressOf(draft.to);
  if (!to) return { ok: false, detail: "That message has no address to reply to.", messageId: null };

  const smtpHost = trimmed(env.MAIL_SMTP_HOST) || settings.host.replace(/^imap\./, "smtp.");
  const smtpPort = Number(env.MAIL_SMTP_PORT) || (settings.secure ? 465 : 587);
  const smtpSecure = env.MAIL_SMTP_SECURE === undefined ? settings.secure : trimmed(env.MAIL_SMTP_SECURE) !== "false";
  const from = trimmed(env.MAIL_FROM) || settings.user;

  try {
    const nodemailer = require("nodemailer");
    const auth = settings.oauth
      ? {
          type: "OAuth2" as const,
          user: settings.user,
          clientId: settings.oauth.clientId,
          clientSecret: settings.oauth.clientSecret,
          refreshToken: settings.oauth.refreshToken,
        }
      : { user: settings.user, pass: settings.password };
    const transport = nodemailer.createTransport({ host: smtpHost, port: smtpPort, secure: smtpSecure, auth });
    const info = await transport.sendMail({
      from,
      to,
      subject: draft.subject.startsWith("Re:") ? draft.subject : `Re: ${draft.subject}`,
      text: body,
    });
    return { ok: true, detail: "Sent by email.", messageId: trimmed(info?.messageId) || null };
  } catch (error: any) {
    return { ok: false, detail: `The mail server did not send it: ${String(error?.message || error).slice(0, 160)}`, messageId: null };
  }
}

/**
 * Sends a reply the way that source needs it. Whatnot is not included: its
 * Seller API has no buyer-message endpoint, so there is nowhere to send to.
 */
export async function sendReply(
  draft: ReplyDraft,
  body: string,
  options: {
    ebayToken?: string;
    fetchImpl?: (url: string, init?: Record<string, any>) => Promise<any>;
    env?: Record<string, string | undefined>;
  } = {},
): Promise<SendResult> {
  if (draft.source === "ebay") {
    if (!options.ebayToken) {
      return { ok: false, detail: "eBay is not connected on this server, so the reply was not sent.", messageId: null };
    }
    return sendEbayReply(draft, body, {
      token: options.ebayToken,
      fetchImpl: options.fetchImpl,
      env: options.env,
    });
  }
  if (draft.source === "email") {
    return sendEmailReply(draft, body, { env: options.env });
  }
  return {
    ok: false,
    detail: "Whatnot has no buyer-message API, so a reply cannot be sent from here. Copy the text and send it in Whatnot.",
    messageId: null,
  };
}

// lib/assistant/sources/email.ts
// Reads real buyer email from the owner's own mailbox over IMAP.
//
// Two ways to connect, both server-side only:
//   - MAIL_USERNAME + MAIL_PASSWORD  (a normal password or an app password)
//   - MAIL_OAUTH_CLIENT_ID + MAIL_OAUTH_CLIENT_SECRET + MAIL_OAUTH_REFRESH_TOKEN
//
// Nothing about the mailbox is written to the browser except the message
// text itself. The password, the refresh token and the access token stay in
// the server environment.

import { BuyerMessageSchema, type BuyerMessage, type SourceConnection } from "../types";

type FetchLike = (url: string, init?: Record<string, any>) => Promise<any>;

export type MailSettings = {
  host: string;
  port: number;
  secure: boolean;
  mailbox: string;
  days: number;
  user: string;
  password: string;
  oauth: { clientId: string; clientSecret: string; refreshToken: string } | null;
};

export function trimmed(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * Reads the mail settings from the server environment. Returns null when the
 * mailbox is not set up, so the page can say "Not connected".
 */
export function readMailSettings(env: Record<string, string | undefined> = process.env): MailSettings | null {
  const host = trimmed(env.MAIL_IMAP_HOST);
  const user = trimmed(env.MAIL_USERNAME);
  const password = trimmed(env.MAIL_PASSWORD);
  const oauthId = trimmed(env.MAIL_OAUTH_CLIENT_ID);
  const oauthSecret = trimmed(env.MAIL_OAUTH_CLIENT_SECRET);
  const oauthRefresh = trimmed(env.MAIL_OAUTH_REFRESH_TOKEN);

  const oauth = oauthId && oauthSecret && oauthRefresh ? { clientId: oauthId, clientSecret: oauthSecret, refreshToken: oauthRefresh } : null;
  if (!host || !user || (!password && !oauth)) return null;

  return {
    host,
    port: Number(env.MAIL_IMAP_PORT) || 993,
    secure: env.MAIL_IMAP_SECURE === undefined ? true : trimmed(env.MAIL_IMAP_SECURE) !== "false",
    mailbox: trimmed(env.MAIL_FOLDER) || "INBOX",
    days: Math.min(90, Math.max(1, Number(env.MAIL_DAYS) || 14)),
    user,
    password,
    oauth,
  };
}

/** Turns HTML into plain text a buyer would have written. */
export function htmlToText(html: string): string {
  return String(html || "")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|tr|li|h[1-6])>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** A short, readable summary of a message body for the list view. */
export function previewOf(body: string, limit = 240) {
  const text = String(body || "").replace(/\s+/g, " ").trim();
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

/** Swaps an OAuth refresh token for a short-lived access token. */
export async function getMailAccessToken(
  settings: MailSettings,
  options: { fetchImpl?: FetchLike; env?: Record<string, string | undefined> } = {},
): Promise<{ token: string | null; reason: string }> {
  if (!settings.oauth) return { token: null, reason: "No mail OAuth is set up." };
  const fetchImpl = options.fetchImpl || (globalThis.fetch as FetchLike);
  const env = options.env || process.env;
  const provider = trimmed(env.MAIL_OAUTH_PROVIDER) || "google";
  const url =
    provider === "microsoft"
      ? "https://login.microsoftonline.com/common/oauth2/v2.0/token"
      : "https://oauth2.googleapis.com/token";
  try {
    const res = await fetchImpl(url, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: settings.oauth.clientId,
        client_secret: settings.oauth.clientSecret,
        refresh_token: settings.oauth.refreshToken,
        grant_type: "refresh_token",
      }).toString(),
    });
    const json = await res.json().catch(() => null);
    if (!res.ok || !json?.access_token) {
      return { token: null, reason: `Mail sign-in failed (${res.status}).` };
    }
    return { token: String(json.access_token), reason: "" };
  } catch (error: any) {
    return { token: null, reason: `Mail sign-in failed: ${String(error?.message || error).slice(0, 120)}` };
  }
}

/** Turns one raw mail into a buyer message. */
export function normalizeMailMessage(input: {
  uid: string | number;
  subject?: string;
  from?: string;
  to?: string;
  date?: string;
  text?: string;
  html?: string;
  seen?: boolean;
}): BuyerMessage | null {
  const body = trimmed(input.text) || htmlToText(input.html || "");
  if (!body) return null;
  const subject = trimmed(input.subject) || "(no subject)";
  const links = extractMailLinks(input.html || input.text || "");
  return BuyerMessageSchema.parse({
    id: `email:${input.uid}`,
    source: "email",
    conversationId: null,
    subject,
    body: body.slice(0, 8000),
    from: trimmed(input.from) || "",
    to: trimmed(input.to) || "",
    receivedAt: trimmed(input.date) || "",
    unread: input.seen === false,
    direction: "in",
    orderId: null,
    itemTitle: null,
    itemUrl: null,
    buyer: null,
    listingId: null,
    openUrl: links[0] || null,
    kind: null,
    via: "email",
    links,
  });
}

/** Every http link found in an email, in the order they appear. */
export function extractMailLinks(text: string): string[] {
  const source = String(text || "");
  const links: string[] = [];
  const pattern = /https?:\/\/[^\s"'<>\)]+/gi;
  let match = pattern.exec(source);
  while (match) {
    const link = match[0].replace(/[.,;:]+$/, "");
    if (!links.includes(link)) links.push(link);
    match = pattern.exec(source);
  }
  return links.slice(0, 25);
}

/**
 * Reads the recent messages from the mailbox. Returns real messages only —
 * if the mailbox cannot be read, the reason comes back instead.
 */
export async function fetchMailMessages(options: {
  settings?: MailSettings | null;
  env?: Record<string, string | undefined>;
  fetchImpl?: FetchLike;
  limit?: number;
}): Promise<{ messages: BuyerMessage[]; error: string | null }> {
  const settings = options.settings ?? readMailSettings(options.env || process.env);
  if (!settings) return { messages: [], error: "Email is not connected on this server." };

  let accessToken: string | undefined;
  if (settings.oauth) {
    const token = await getMailAccessToken(settings, { fetchImpl: options.fetchImpl, env: options.env });
    if (!token.token) return { messages: [], error: token.reason };
    accessToken = token.token;
  }

  const limit = options.limit ?? 40;
  let client: any;
  try {
    const { ImapFlow } = require("imapflow");
    client = new ImapFlow({
      host: settings.host,
      port: settings.port,
      secure: settings.secure,
      logger: false,
      auth: accessToken
        ? { user: settings.user, accessToken }
        : { user: settings.user, pass: settings.password },
    });
    await client.connect();
    const lock = await client.getMailboxLock(settings.mailbox);
    try {
      const since = new Date(Date.now() - settings.days * 24 * 60 * 60 * 1000);
      const uids: number[] = (await client.search({ since })) || [];
      const chosen = uids.slice(-limit).reverse();
      const messages: BuyerMessage[] = [];
      for (const uid of chosen) {
        const fetched = await client.fetchOne(uid, { envelope: true, source: true, flags: true });
        if (!fetched) continue;
        const envelope = fetched.envelope || {};
        const source = fetched.source ? String(fetched.source) : "";
        const normalized = normalizeMailMessage({
          uid,
          subject: envelope.subject,
          from: envelope.from?.[0]?.address || envelope.from?.[0]?.name || "",
          to: envelope.to?.[0]?.address || "",
          date: envelope.date ? new Date(envelope.date).toISOString() : "",
          text: extractPlainText(source),
          html: extractHtmlPart(source),
          seen: (fetched.flags || []).includes("\\Seen"),
        });
        if (normalized) messages.push(normalized);
      }
      return { messages, error: null };
    } finally {
      await lock.release();
    }
  } catch (error: any) {
    return { messages: [], error: `The mailbox did not answer: ${String(error?.message || error).slice(0, 160)}` };
  } finally {
    try {
      await client?.logout();
    } catch {
      // nothing to do
    }
  }
}

/** Pulls the plain-text part out of a raw email. */
export function extractPlainText(raw: string): string {
  const source = String(raw || "");
  const match = source.match(/Content-Type:\s*text\/plain[^]*?\r?\n\r?\n([\s\S]*?)(?=\r?\n--[^\r\n]+--|$)/i);
  if (!match) return "";
  return match[1]
    .replace(/\r\n/g, "\n")
    .replace(/^>.*$/gm, "")
    .trim();
}

/** Pulls the HTML part out of a raw email. */
export function extractHtmlPart(raw: string): string {
  const source = String(raw || "");
  const match = source.match(/Content-Type:\s*text\/html[^]*?\r?\n\r?\n([\s\S]*?)(?=\r?\n--[^\r\n]+--|$)/i);
  return match ? match[1].trim() : "";
}

/** The email column of the connections table. */
export function emailConnection(state: SourceConnection["state"], detail: string): SourceConnection {
  return {
    source: "email",
    label: "Email",
    state,
    detail,
    capabilities: state === "connected" ? ["messages"] : [],
    missing: state === "connected" ? ["orders", "inventory"] : ["messages", "orders", "inventory"],
    checkedAt: new Date().toISOString(),
  };
}

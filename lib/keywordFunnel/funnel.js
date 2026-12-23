"use strict";
// lib/keywordFunnel/funnel.js
// Watches comments on Joshua's OWN Instagram and Facebook posts for the
// keyword he set (default LINK) and replies. Rules enforced here, in order:
//   1. The post must be switched ON by Joshua (per post) — nothing sends
//      otherwise.
//   2. The platform must allow the reply mode (see rules.js with citations):
//      public replies for Instagram/Facebook; a private reply only when the
//      messaging permission flag is set, one per comment; TikTok never.
//   3. Hourly cap, never twice the same comment, abuse skips.
// Real APIs only (Graph API with Joshua's own tokens); in tests the network
// is mocked. Nothing is ever invented.

const { RULES } = require("./rules");
const log = require("./log");
const { STORE_URL } = require("../myStore");

const DEFAULT_KEYWORD = "LINK";
const MAX_COMMENT_LEN = 500;
const ABUSE_WORDS = [
  "free followers", "crypto giveaway", "dm me money", "make $$$", "buy followers",
  "click my bio", "whatsapp me", "telegram me", "onlyfans", "nudes", "casino", "betting tips",
];

function clip(v, n) {
  return String(v == null ? "" : v).replace(/\s+/g, " ").trim().slice(0, n);
}

function keywordFor(env = process.env, state = null) {
  const k = String(env.KEYWORD_FUNNEL_KEYWORD || (state && state.keyword) || DEFAULT_KEYWORD).trim();
  return k || DEFAULT_KEYWORD;
}

/** Word-boundary, case-insensitive keyword match. */
function matchesKeyword(text, keyword) {
  const t = String(text || "");
  if (!t.trim() || !keyword) return false;
  const escaped = keyword.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^|[^a-z0-9])${escaped}(?:[^a-z0-9]|$)`, "i").test(t);
}

/** Returns a skip reason string, or null when the comment looks safe. */
function abuseReason(comment, authorCounts = {}) {
  const text = String(comment.text || "");
  const author = String(comment.username || comment.author || "unknown");
  if (!text.trim()) return "empty comment";
  if (text.length > MAX_COMMENT_LEN) return "very long comment";
  if (/https?:\/\//i.test(text)) return "comment contains a link (typical spam)";
  const lower = text.toLowerCase();
  if (ABUSE_WORDS.some((w) => lower.includes(w))) return "matches spam/abuse word list";
  const letters = text.replace(/[^a-zA-Z]/g, "");
  if (letters.length >= 20 && letters === letters.toUpperCase() && /[A-Z]{4}/.test(letters)) return "all-caps shouting";
  if ((authorCounts[author] || 0) >= 3) return "same author commented too many times";
  return null;
}

/** The public reply text with the tracked store link. */
function publicReplyText({ keyword, postId, platform, storeUrl = STORE_URL }) {
  const u = new URL(storeUrl || STORE_URL_RULE());
  u.searchParams.set("utm_source", platform);
  u.searchParams.set("utm_medium", "keyword-funnel");
  u.searchParams.set("utm_campaign", clip(postId, 40));
  return `Thanks for the interest! ${storeUrl ? "Grab it here" : "The shop lives here"}: ${u.toString()}`;
}

function STORE_URL_RULE() {
  return STORE_URL;
}

/** Private reply text (one-per-comment paths only). */
function privateReplyText({ keyword, postId, platform, storeUrl = STORE_URL }) {
  return `Hey! You asked with "${keyword}" — here's the listing: ${publicReplyText({ keyword, postId, platform, storeUrl })}`;
}

/**
 * Real comment fetch for Joshua's own posts. Instagram: /{media-id}/comments.
 * Facebook: /{post-id}/comments. Returns {ok, comments} or {ok:false, reason}.
 */
async function fetchComments(platform, postId, { env = process.env, fetchImpl = fetch } = {}) {
  const token =
    platform === "instagram"
      ? String(env.IG_ACCESS_TOKEN || env.INSTAGRAM_ACCESS_TOKEN || "").trim()
      : String(env.FB_ACCESS_TOKEN || env.FACEBOOK_PAGE_ACCESS_TOKEN || "").trim();
  if (!token) {
    return { ok: false, reason: `${platform} is not connected (no ${platform === "instagram" ? "IG_ACCESS_TOKEN" : "FB_ACCESS_TOKEN"}). Nothing scanned.` };
  }
  const base = platform === "instagram" ? "https://graph.instagram.com/v18.0" : "https://graph.facebook.com/v21.0";
  const url = `${base}/${encodeURIComponent(postId)}/comments?fields=id,text,username,timestamp&limit=50&access_token=${encodeURIComponent(token)}`;
  try {
    const res = await fetchImpl(url, { method: "GET" });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      return { ok: false, reason: `${platform} comments returned HTTP ${res.status}${body?.error?.message ? `: ${clip(body.error.message, 120)}` : ""}` };
    }
    const comments = (Array.isArray(body.data) ? body.data : []).map((c) => ({
      id: String(c.id || ""),
      text: String(c.text || c.message || ""),
      username: String(c.username || c.from?.name || c.from?.id || "unknown"),
      timestamp: c.timestamp || null,
    }));
    return { ok: true, comments };
  } catch (err) {
    return { ok: false, reason: `Could not reach ${platform}: ${clip(err.message, 120)}` };
  }
}

/** Send one public reply through the real API. */
async function sendPublicReply(platform, commentId, replyText, { env = process.env, fetchImpl = fetch } = {}) {
  const token =
    platform === "instagram"
      ? String(env.IG_ACCESS_TOKEN || env.INSTAGRAM_ACCESS_TOKEN || "").trim()
      : String(env.FB_ACCESS_TOKEN || env.FACEBOOK_PAGE_ACCESS_TOKEN || "").trim();
  if (!token) return { ok: false, reason: `${platform} not connected` };
  const base = platform === "instagram" ? "https://graph.instagram.com/v18.0" : "https://graph.facebook.com/v21.0";
  const url = `${base}/${encodeURIComponent(commentId)}/replies`;
  try {
    const res = await fetchImpl(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: replyText, access_token: token }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, reason: `HTTP ${res.status}${body?.error?.message ? `: ${clip(body.error.message, 120)}` : ""}` };
    return { ok: true, id: body.id || null };
  } catch (err) {
    return { ok: false, reason: clip(err.message, 120) };
  }
}

/** One private reply per comment (the Meta private-replies paths). */
async function sendPrivateReply(platform, commentId, replyText, { env = process.env, fetchImpl = fetch } = {}) {
  if (platform === "instagram") {
    const token = String(env.IG_ACCESS_TOKEN || env.INSTAGRAM_ACCESS_TOKEN || "").trim();
    const igUserId = String(env.IG_USER_ID || "").trim();
    if (!token || !igUserId) return { ok: false, reason: "Instagram messaging needs IG_ACCESS_TOKEN and IG_USER_ID" };
    const url = `https://graph.instagram.com/v18.0/${encodeURIComponent(igUserId)}/messages`;
    try {
      const res = await fetchImpl(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          recipient: { comment_id: commentId },
          message: { text: replyText },
          access_token: token,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) return { ok: false, reason: `HTTP ${res.status}${body?.error?.message ? `: ${clip(body.error.message, 120)}` : ""}` };
      return { ok: true, id: body.recipient_id || null };
    } catch (err) {
      return { ok: false, reason: clip(err.message, 120) };
    }
  }
  if (platform === "facebook") {
    const token = String(env.FB_ACCESS_TOKEN || env.FACEBOOK_PAGE_ACCESS_TOKEN || "").trim();
    const pageId = String(env.FB_PAGE_ID || "").trim();
    if (!token || !pageId) return { ok: false, reason: "Facebook private replies need FB_ACCESS_TOKEN and FB_PAGE_ID" };
    const url = `https://graph.facebook.com/v21.0/${encodeURIComponent(pageId)}/messages`;
    try {
      const res = await fetchImpl(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          recipient: { comment_id: commentId },
          message: { text: replyText },
          access_token: token,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) return { ok: false, reason: `HTTP ${res.status}${body?.error?.message ? `: ${clip(body.error.message, 120)}` : ""}` };
      return { ok: true, id: body.recipient_id || null };
    } catch (err) {
      return { ok: false, reason: clip(err.message, 120) };
    }
  }
  return { ok: false, reason: "No private reply path for this platform" };
}

/**
 * Scan one post and (when Joshua enabled it and not dryRun) send replies.
 * Returns a plain report: every comment's outcome with its reason.
 */
async function scanAndReply({ platform, postId, dryRun = true, env = process.env, fetchImpl = fetch } = {}) {
  const report = { platform, postId, enabled: false, keyword: null, scanned: 0, matched: 0, replied: 0, skippedByCap: 0, results: [], note: null };
  if (!["instagram", "facebook", "tiktok"].includes(platform)) {
    report.note = "Unknown platform";
    return report;
  }
  if (platform === "tiktok") {
    report.note = "TikTok has no automated reply path (no comment API for this funnel; no comment-to-DM). See the rules report. Joshua replies by hand.";
    return report;
  }
  const state = await log.readState(env);
  const enabled = await log.isEnabled(platform, postId, env);
  report.enabled = enabled;
  if (!enabled) {
    report.note = "This post is OFF. Nothing was scanned or sent until Joshua turns the funnel on for this post.";
    return report;
  }
  const keyword = keywordFor(env, state);
  report.keyword = keyword;
  const fetched = await fetchComments(platform, postId, { env, fetchImpl });
  if (!fetched.ok) {
    report.note = fetched.reason;
    return report;
  }
  report.scanned = fetched.comments.length;
  const messagingOn = platform === "instagram"
    ? String(env.IG_MESSAGING_ENABLED || "").trim() === "true"
    : String(env.FB_MESSAGING_ENABLED || "").trim() === "true";

  for (const comment of fetched.comments) {
    const r = { commentId: clip(comment.id, 120), author: clip(comment.username, 60), text: clip(comment.text, 120), outcome: null, reason: null, mode: null };
    if (!matchesKeyword(comment.text, keyword)) {
      r.outcome = "no-keyword";
      report.results.push(r);
      continue;
    }
    report.matched += 1;
    if (await log.hasReplied(comment.id, env)) {
      r.outcome = "already-replied";
      report.results.push(r);
      continue;
    }
    const seen = {};
    for (const [key, count] of Object.entries(state.seenAuthors || {})) {
      if (key.startsWith(`${platform}:`)) seen[key.slice(platform.length + 1)] = count;
    }
    const abuse = abuseReason(comment, seen);
    if (abuse) {
      await log.bumpAuthor(platform, comment.username, env);
      r.outcome = "skipped-abuse";
      r.reason = abuse;
      report.results.push(r);
      continue;
    }
    if (!(await log.underCap(env))) {
      r.outcome = "skipped-cap";
      r.reason = `Hourly cap of ${log.maxPerHour(env)} replies reached`;
      report.results.push(r);
      report.skippedByCap += 1;
      continue;
    }
    const replyText = publicReplyText({ keyword, postId, platform });
    if (dryRun) {
      r.outcome = "matched-dry-run";
      r.mode = "public";
      r.reason = "Dry run: nothing sent. Turn the funnel on and run without dryRun to send.";
      await log.recordReply({ platform, postId, commentId: comment.id, author: comment.username, commentText: comment.text, replyText, mode: "public", dryRun: true }, env);
      report.results.push(r);
      continue;
    }
    const sent = await sendPublicReply(platform, comment.id, replyText, { env, fetchImpl });
    if (!sent.ok) {
      r.outcome = "send-failed";
      r.reason = sent.reason;
      report.results.push(r);
      continue;
    }
    r.outcome = "replied-public";
    r.mode = "public";
    report.replied += 1;
    await log.recordReply({ platform, postId, commentId: comment.id, author: comment.username, commentText: comment.text, replyText, mode: "public", at: new Date().toISOString() }, env);

    // One private reply per comment, only when the messaging permission is on.
    if (messagingOn && RULES[platform].privateReply.allowed === "conditional") {
      const dm = await sendPrivateReply(platform, comment.id, privateReplyText({ keyword, postId, platform }), { env, fetchImpl });
      if (dm.ok) {
        r.outcome = "replied-public-and-private";
        r.mode = "public+private";
        await log.recordReply({ platform, postId, commentId: `${comment.id}:private`, author: comment.username, commentText: comment.text, replyText: privateReplyText({ keyword, postId, platform }), mode: "private" }, env);
      } else {
        r.reason = `public sent; private reply failed: ${dm.reason}`;
      }
    }
    report.results.push(r);
  }
  return report;
}

module.exports = {
  matchesKeyword,
  abuseReason,
  publicReplyText,
  privateReplyText,
  fetchComments,
  sendPublicReply,
  sendPrivateReply,
  scanAndReply,
  keywordFor,
  MAX_COMMENT_LEN,
};

"use strict";
// lib/buddy/loungeActivity.js
// Posts BossListers operational events to the local Buddy Lounge (/api/activity).
// Never slows or breaks the app if the Lounge is offline, and never sends
// keys, tokens, or buyer details.

const DEFAULT_LOUNGE_URL = "http://127.0.0.1:3300";
const OUTCOMES = new Set(["worked", "failed", "unknown"]);

function scrubText(value, maxLen = 400) {
  let s = String(value || "").trim();
  // Strip bearer tokens, common key formats, and email addresses
  s = s.replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [redacted]");
  s = s.replace(/\b(sk-[A-Za-z0-9_-]{8,}|eyJ[A-Za-z0-9._-]{10,}|sb_[A-Za-z0-9_-]{8,}|wn_pat_tk_[A-Za-z0-9_-]+|ghp_[A-Za-z0-9]{12,})\b/g, "[redacted]");
  s = s.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[buyer-email]");
  return s.slice(0, maxLen);
}

function resolveLoungeBase(env = process.env) {
  const raw = String(env.BUDDY_LOUNGE_URL || env.LOUNGE_URL || DEFAULT_LOUNGE_URL).trim();
  return raw.replace(/\/+$/, "");
}

/**
 * Post one activity event to the Buddy Lounge.
 * Returns { ok: true, id } on success, or { ok: false, skipped: true } when offline/unreachable.
 */
async function postLoungeActivity(
  {
    source = "bosslisters",
    kind = "event",
    title,
    text = "",
    outcome = "unknown",
    at,
    link = "",
    maxText = 600,
  } = {},
  { env = process.env, fetchImpl = fetch, timeoutMs = 2000 } = {},
) {
  if (!title) return { ok: false, skipped: true, reason: "missing title" };
  const base = resolveLoungeBase(env);
  if (!base) return { ok: false, skipped: true, reason: "no lounge url" };

  const safeOutcome = OUTCOMES.has(outcome) ? outcome : "unknown";
  const payload = {
    source: scrubText(source, 80) || "bosslisters",
    kind: scrubText(kind, 80) || "event",
    title: scrubText(title, 160),
    text: scrubText(text, maxText),
    outcome: safeOutcome,
    at: at || new Date().toISOString(),
    link: scrubText(link, 200),
  };

  const headers = { "Content-Type": "application/json" };
  const token = String(env.ACTIVITY_TOKEN || "").trim();
  if (token) headers["X-Activity-Token"] = token;

  try {
    const res = await fetchImpl(`${base}/api/activity`, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return { ok: false, skipped: true, status: res.status };
    const data = await res.json().catch(() => ({}));
    return { ok: true, id: data?.id ?? null };
  } catch {
    return { ok: false, skipped: true };
  }
}

/**
 * Read recent Lounge activity and notes for BossListers Buddy.
 * Never throws if the Lounge is offline.
 */
async function readLoungeActivity(
  { limit = 40 } = {},
  { env = process.env, fetchImpl = fetch, timeoutMs = 2000 } = {},
) {
  const base = resolveLoungeBase(env);
  const headers = {};
  const token = String(env.ACTIVITY_TOKEN || "").trim();
  if (token) headers["X-Activity-Token"] = token;

  try {
    const res = await fetchImpl(`${base}/api/activity/notes?limit=${encodeURIComponent(String(limit))}`, {
      method: "GET",
      headers,
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      return { available: false, reason: `Buddy Lounge returned HTTP ${res.status}`, activity: [], notes: [] };
    }
    const data = await res.json().catch(() => ({}));
    return {
      available: true,
      activity: Array.isArray(data.activity) ? data.activity : [],
      notes: Array.isArray(data.notes) ? data.notes : [],
      unprocessed: Number(data.unprocessed || 0),
    };
  } catch {
    return { available: false, reason: "Buddy Lounge is offline or unreachable.", activity: [], notes: [] };
  }
}

module.exports = {
  postLoungeActivity,
  readLoungeActivity,
  resolveLoungeBase,
  scrubText,
};

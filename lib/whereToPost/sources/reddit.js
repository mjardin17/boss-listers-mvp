// lib/whereToPost/sources/reddit.js
// Official Reddit Data API (OAuth, read-only) — TERMS GATE FIRST.
//
// Reddit's Data API Terms (s3.1, revised 2026-07-20) require a separate
// agreement for commercial use, and new public API access closed 2026-10-31.
// BossListers counts as commercial, so this source is DISABLED unless the
// operator sets REDDIT_DATA_API_APPROVED=yes together with credentials —
// i.e. they confirm they hold Reddit's approval. Without that the finder
// reports the license requirement and stops: no request is made, ever.
//
// When enabled: OAuth client-credentials, descriptive User-Agent, sequential
// requests well under 100 QPM, 429 → stop and report (no retry storm).
// Read-only: search subreddits, read subscriber counts, recent-post activity
// and /about/rules. No posts, no votes, no joins, no DMs.

const { classifyRulesText } = require("../rules");

const UA = String(process.env.REDDIT_USER_AGENT || "web:bosslisters-where-to-post:1.0.0");
const API = "https://www.reddit.com";
const REQUEST_GAP_MS = 300; // ~200 requests/min worst case, under the 100 QPM limit
const DETAILS_LIMIT = 6; // subreddits we read rules/activity for

function isRedditEnabled(env = process.env) {
  const approved = String(env.REDDIT_DATA_API_APPROVED || "").trim() === "yes";
  const clientId = String(env.REDDIT_CLIENT_ID || "").trim();
  const clientSecret = String(env.REDDIT_CLIENT_SECRET || "").trim();
  if (approved && clientId && clientSecret) return { enabled: true, reason: "operator-confirmed approval with credentials" };
  return {
    enabled: false,
    reason:
      "Reddit's Data API Terms require a separate agreement for commercial use and new public API requests closed 2026-10-31. Set REDDIT_CLIENT_ID, REDDIT_CLIENT_SECRET and REDDIT_DATA_API_APPROVED=yes only if you hold Reddit's approval; otherwise this source stays stopped.",
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getRedditToken({ env = process.env, fetchImpl = fetch } = {}) {
  const auth = Buffer.from(`${env.REDDIT_CLIENT_ID}:${env.REDDIT_CLIENT_SECRET}`).toString("base64");
  const res = await fetchImpl(`${API}/api/v1/access_token`, {
    method: "POST",
    headers: {
      Authorization: `Basic ${auth}`,
      "Content-Type": "application/x-www-form-urlencoded",
      "User-Agent": UA,
    },
    body: "grant_type=client_credentials",
  });
  if (!res.ok) return { ok: false, reason: `token request failed (HTTP ${res.status})` };
  const json = await res.json();
  if (!json.access_token) return { ok: false, reason: "no access token in Reddit's reply" };
  return { ok: true, token: json.access_token, expires_in: Number(json.expires_in) || 3600 };
}

async function redditGet(pathname, { token, fetchImpl = fetch, env = process.env } = {}) {
  const res = await fetchImpl(`${API}${pathname}`, {
    headers: { Authorization: `Bearer ${token}`, "User-Agent": UA },
  });
  if (res.status === 429) return { ok: false, rateLimited: true, reason: "Reddit rate limit hit (HTTP 429) — stopping, no retry storm." };
  if (!res.ok) return { ok: false, reason: `Reddit HTTP ${res.status} for ${pathname}` };
  return { ok: true, json: await res.json() };
}

/** Parse the subreddits/search.json listing into candidates. */
function parseSubredditSearch(json) {
  const children = json?.data?.children || [];
  const out = [];
  for (const child of children) {
    const d = child?.data;
    if (!d || !d.display_name) continue;
    out.push({
      name: `r/${d.display_name}`,
      displayName: d.display_name,
      url: `https://www.reddit.com/r/${d.display_name}/`,
      title: String(d.title || ""),
      description: String(d.public_description || d.description || ""),
      subscribers: Number.isFinite(d.subscribers) ? d.subscribers : null,
      language: d.lang || null,
      source: "reddit_official_api",
    });
  }
  return out;
}

/** Parse /r/x/about.json for size + language. */
function parseAbout(json) {
  const d = json?.data;
  if (!d) return { subscribers: null, language: null, description: "" };
  return {
    subscribers: Number.isFinite(d.subscribers) ? d.subscribers : null,
    language: d.lang || null,
    description: String(d.public_description || ""),
    activeUserCount: Number.isFinite(d.active_user_count) ? d.active_user_count : null,
  };
}

/**
 * Real activity: posts per day computed from the newest posts' timestamps.
 * Insufficient spread → null ("unknown"), never a guessed number.
 */
function parsePostsPerDay(newJson, { now = new Date() } = {}) {
  const children = newJson?.data?.children || [];
  const times = children
    .map((c) => Number(c?.data?.created_utc))
    .filter((t) => Number.isFinite(t) && t > 0)
    .sort((a, b) => b - a); // newest first
  if (times.length < 2) return null;
  const newest = times[0];
  const oldest = times[times.length - 1];
  const spanSec = newest - oldest;
  if (spanSec < 1800) return null; // all within 30 minutes — not enough spread
  const spanDays = spanSec / 86400;
  const count = times.filter((t) => t <= now.getTime() / 1000).length;
  return Math.round((count / spanDays) * 10) / 10;
}

/** Parse /r/x/about/rules.json into text + count + classification. */
function parseRules(json) {
  const rules = json?.data?.rules || [];
  const text = rules
    .map((r) => `${r.short_name || ""}: ${r.description || ""}`.trim())
    .filter(Boolean)
    .join("\n");
  return { items: rules, text, count: rules.length, classification: classifyRulesText(text) };
}

/**
 * Search subreddits for the item. Returns candidates only — details are
 * fetched separately so a rate limit mid-way still keeps what we have.
 */
async function searchSubreddits({ query, env = process.env, fetchImpl = fetch, limit = 10 } = {}) {
  const gate = isRedditEnabled(env);
  if (!gate.enabled) return { ok: false, disabled: true, reason: gate.reason, candidates: [] };
  const tokenRes = await getRedditToken({ env, fetchImpl });
  if (!tokenRes.ok) return { ok: false, disabled: false, reason: tokenRes.reason, candidates: [] };
  const q = encodeURIComponent(String(query || "").trim());
  const got = await redditGet(`/subreddits/search.json?q=${q}&limit=${limit}&raw_json=1`, { token: tokenRes.token, fetchImpl, env });
  if (!got.ok) return { ok: false, disabled: false, reason: got.reason, rateLimited: Boolean(got.rateLimited), candidates: [] };
  return { ok: true, token: tokenRes.token, candidates: parseSubredditSearch(got.json) };
}

/** Read size/activity/rules for one subreddit (3 read-only requests). */
async function readSubreddit(displayName, { token, env = process.env, fetchImpl = fetch, now = new Date(), pauseMs = REQUEST_GAP_MS } = {}) {
  const about = await redditGet(`/r/${displayName}/about.json?raw_json=1`, { token, fetchImpl, env });
  if (!about.ok) return { ok: false, reason: about.reason, rateLimited: Boolean(about.rateLimited) };
  await sleep(pauseMs);
  const rules = await redditGet(`/r/${displayName}/about/rules.json?raw_json=1`, { token, fetchImpl, env });
  await sleep(pauseMs);
  const fresh = await redditGet(`/r/${displayName}/new.json?limit=50&raw_json=1`, { token, fetchImpl, env });
  await sleep(pauseMs);

  const a = parseAbout(about.json);
  const r = rules.ok ? parseRules(rules.json) : { items: [], text: "", count: null, classification: classifyRulesText("") };
  const postsPerDay = fresh.ok ? parsePostsPerDay(fresh.json, { now }) : null;
  return {
    ok: true,
    subscribers: a.subscribers,
    language: a.language,
    description: a.description || "",
    activeUserCount: a.activeUserCount,
    postsPerDay,
    rules: r,
    rulesRead: Boolean(rules.ok),
    rulesReason: rules.ok ? null : rules.reason,
  };
}

module.exports = {
  isRedditEnabled,
  getRedditToken,
  searchSubreddits,
  readSubreddit,
  parseSubredditSearch,
  parseAbout,
  parsePostsPerDay,
  parseRules,
  REQUEST_GAP_MS,
  DETAILS_LIMIT,
  UA,
};

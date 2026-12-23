"use strict";
// lib/keywordFunnel/log.js
// Keyword funnel state and reply log: DATA_DIR/keywordFunnel.json (gitignored).
// Holds the keyword, the per-post on/off switches Joshua controls, every
// comment already replied to (never twice), the per-hour cap counters, and
// the log of every reply sent. Read by the Publish MCP recent_comments tool.

const fs = require("fs-extra");
const path = require("path");

const DATA_DIR = process.env.DATA_DIR || path.join(process.cwd(), "data");
const DB_PATH = path.join(DATA_DIR, "keywordFunnel.json");

const DEFAULT_MAX_PER_HOUR = Number(process.env.KEYWORD_FUNNEL_MAX_PER_HOUR || 10);
const PLATFORMS = ["instagram", "facebook", "tiktok"];

function emptyState() {
  return {
    keyword: "LINK",
    storeUrl: null,
    enabledPosts: {}, // "platform:postId" -> { enabled: true, by, at }
    seenCommentIds: {}, // commentId -> sentAt (never reply twice)
    seenAuthors: {}, // "platform:author" -> count (abuse signal)
    hourly: {}, // "2026-12-23T14" -> replies sent in that hour
    comments: [], // last matched comments (scrubbed, capped)
    replies: [], // every reply sent, in order
    updatedAt: new Date().toISOString(),
  };
}

async function readState(env = process.env) {
  try {
    const state = await fs.readJson(DB_PATH);
    if (state && typeof state === "object" && state.enabledPosts) return state;
    return emptyState();
  } catch {
    return emptyState();
  }
}

async function writeState(state) {
  state.updatedAt = new Date().toISOString();
  if (state.comments.length > 200) state.comments = state.comments.slice(-200);
  if (state.replies.length > 200) state.replies = state.replies.slice(-200);
  await fs.ensureDir(DATA_DIR);
  await fs.writeJson(DB_PATH, state, { spaces: 2 });
  return state;
}

function clip(v, n) {
  return String(v == null ? "" : v).replace(/\s+/g, " ").trim().slice(0, n);
}

/** Read view for the MCP recent_comments tool and the UI. */
async function readLog({ limit = 30, env = process.env } = {}) {
  const state = await readState(env);
  const n = Math.max(1, Math.min(100, Number(limit) || 30));
  return {
    keyword: state.keyword,
    enabledPosts: state.enabledPosts,
    comments: state.comments.slice(-n),
    replies: state.replies.slice(-n),
    maxPerHour: maxPerHour(env),
    updatedAt: state.updatedAt,
  };
}

function maxPerHour(env = process.env) {
  const n = Number(env.KEYWORD_FUNNEL_MAX_PER_HOUR);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : DEFAULT_MAX_PER_HOUR;
}

function postKey(platform, postId) {
  return `${clip(platform, 20)}:${clip(postId, 80)}`;
}

async function isEnabled(platform, postId, env = process.env) {
  const state = await readState(env);
  return Boolean(state.enabledPosts[postKey(platform, postId)]?.enabled);
}

/** Joshua's per-post switch. Only his API calls this. */
async function setPostEnabled(platform, postId, enabled, { by = "joshua", env = process.env } = {}) {
  const state = await readState(env);
  const key = postKey(platform, postId);
  if (enabled) {
    state.enabledPosts[key] = { enabled: true, by: clip(by, 40), at: new Date().toISOString() };
  } else {
    delete state.enabledPosts[key];
  }
  await writeState(state);
  return state.enabledPosts[key] || { enabled: false };
}

async function setKeyword(keyword, storeUrl, env = process.env) {
  const state = await readState(env);
  state.keyword = clip(keyword, 40) || "LINK";
  if (storeUrl) state.storeUrl = clip(storeUrl, 300);
  await writeState(state);
  return { keyword: state.keyword, storeUrl: state.storeUrl };
}

async function hasReplied(commentId, env = process.env) {
  const state = await readState(env);
  return Boolean(state.seenCommentIds[clip(commentId, 120)]);
}

async function countThisHour(env = process.env, now = new Date()) {
  const state = await readState(env);
  return state.hourly[now.toISOString().slice(0, 13)] || 0;
}

/** True when the hourly cap still allows one more reply this hour. */
async function underCap(env = process.env, now = new Date()) {
  return (await countThisHour(env, now)) < maxPerHour(env);
}

/**
 * Record one reply in the log. Sent replies update the cap counter and the
 * seen set; dry-run matches are remembered as comments but never counted.
 */
async function recordReply({ platform, postId, commentId, author, commentText, replyText, mode, dryRun = false, at = new Date().toISOString(), reason = null }, env = process.env) {
  const state = await readState(env);
  const entry = {
    platform: clip(platform, 20),
    postId: clip(postId, 80),
    commentId: clip(commentId, 120),
    author: clip(author, 60),
    commentText: clip(commentText, 160),
    replyText: clip(replyText, 400),
    mode: mode === "private" ? "private" : "public",
    dryRun: Boolean(dryRun),
    at,
    reason: reason == null ? null : clip(reason, 200),
  };
  if (!dryRun) {
    state.replies.push(entry);
    state.seenCommentIds[entry.commentId] = at;
    const hour = at.slice(0, 13);
    state.hourly[hour] = (state.hourly[hour] || 0) + 1;
  } else {
    state.seenCommentIds[entry.commentId] = entry.commentId in state.seenCommentIds ? state.seenCommentIds[entry.commentId] : undefined;
    if (state.seenCommentIds[entry.commentId] === undefined) delete state.seenCommentIds[entry.commentId];
  }
  state.comments.push({ platform: entry.platform, postId: entry.postId, commentId: entry.commentId, author: entry.author, text: entry.commentText, matched: true, at });
  await writeState(state);
  return entry;
}

/** Remember an author sighting for the abuse heuristics. */
async function bumpAuthor(platform, author, env = process.env) {
  const state = await readState(env);
  const key = `${clip(platform, 20)}:${clip(author, 60)}`;
  state.seenAuthors[key] = (state.seenAuthors[key] || 0) + 1;
  await writeState(state);
  return state.seenAuthors[key];
}

module.exports = {
  DB_PATH,
  PLATFORMS,
  readState,
  readLog,
  setPostEnabled,
  isEnabled,
  setKeyword,
  hasReplied,
  countThisHour,
  underCap,
  recordReply,
  bumpAuthor,
  maxPerHour,
  postKey,
};

"use strict";
// lib/creatorAnalytics.js
// JOB-CREATOR-GAPS step 4: analytics read-back across all four sites into
// ONE local list (DATA_DIR/creatorAnalytics.json) that the Publish MCP
// post_analytics tool reads. Sources, honestly:
//   - Shelfline stats where it has them (per-post rows, joined to drafts by
//     draftId) — reused via lib/shelflineClient.getStats().
//   - Direct platform reads where Joshua's tokens exist: Instagram media,
//     Facebook Page posts, YouTube videos, Pinterest pins.
//   - Honest blanks otherwise: a row carries the reason instead of numbers.
// Never invents numbers; never prints token values.

const fs = require("fs-extra");
const path = require("path");
const shelfline = require("./shelflineClient");

const DATA_DIR = process.env.DATA_DIR || path.join(process.cwd(), "data");
const DB_PATH = path.join(DATA_DIR, "creatorAnalytics.json");

function clip(v, n) {
  return String(v == null ? "" : v).replace(/\s+/g, " ").trim().slice(0, n);
}

function numOrNull(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function row({ site, postId = null, draftId = null, views = null, likes = null, comments = null, watchTimeSeconds = null, link = null, source, error = null }) {
  return {
    site: clip(site, 20),
    postId: postId == null ? null : clip(postId, 120),
    draftId: draftId == null ? null : clip(draftId, 120),
    views: numOrNull(views),
    likes: numOrNull(likes),
    comments: numOrNull(comments),
    watchTimeSeconds: numOrNull(watchTimeSeconds),
    link: link == null ? null : clip(link, 400),
    source: clip(source, 30),
    error: error == null ? null : clip(error, 200),
    fetchedAt: new Date().toISOString(),
  };
}

async function readStore() {
  try {
    const state = await fs.readJson(DB_PATH);
    if (state && Array.isArray(state.rows)) return state;
    return { rows: [], updatedAt: null };
  } catch {
    return { rows: [], updatedAt: null };
  }
}

async function writeStore(rows) {
  const state = { rows, updatedAt: new Date().toISOString() };
  await fs.ensureDir(DATA_DIR);
  await fs.writeJson(DB_PATH, state, { spaces: 2 });
  return state;
}

/** The local list the MCP post_analytics tool reads. */
async function listAnalytics({ draftId = null, env = process.env } = {}) {
  const store = await readStore();
  if (!store.rows.length) return null;
  const rows = draftId ? store.rows.filter((r) => r.draftId === String(draftId)) : store.rows;
  return rows;
}

async function jsonFetch(fetchImpl, url, opts = {}) {
  const res = await fetchImpl(url, opts);
  const body = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, body };
}

// --- Direct platform readers (only run when the token exists) ---

async function instagramRows({ env, fetchImpl }) {
  const token = String(env.IG_ACCESS_TOKEN || env.INSTAGRAM_ACCESS_TOKEN || "").trim();
  if (!token) return [row({ site: "instagram", source: "instagram-api", error: "not connected: no IG_ACCESS_TOKEN" })];
  const out = [];
  const res = await jsonFetch(fetchImpl, `https://graph.instagram.com/v18.0/me/media?fields=id,permalink,like_count,comments_count&limit=25&access_token=${encodeURIComponent(token)}`);
  if (!res.ok) {
    return [row({ site: "instagram", source: "instagram-api", error: `HTTP ${res.status}` })];
  }
  for (const m of Array.isArray(res.body.data) ? res.body.data : []) {
    out.push(row({ site: "instagram", postId: m.id, views: null, likes: m.like_count, comments: m.comments_count, link: m.permalink, source: "instagram-api" }));
  }
  return out;
}

async function facebookRows({ env, fetchImpl }) {
  const token = String(env.FB_ACCESS_TOKEN || env.FACEBOOK_PAGE_ACCESS_TOKEN || "").trim();
  if (!token) return [row({ site: "facebook", source: "facebook-api", error: "not connected: no FB_ACCESS_TOKEN" })];
  const out = [];
  const res = await jsonFetch(
    fetchImpl,
    `https://graph.facebook.com/v21.0/me/posts?fields=id,permalink_url,likes.summary(true),comments.summary(true)&limit=25&access_token=${encodeURIComponent(token)}`
  );
  if (!res.ok) {
    return [row({ site: "facebook", source: "facebook-api", error: `HTTP ${res.status}` })];
  }
  for (const p of Array.isArray(res.body.data) ? res.body.data : []) {
    const likes = p.likes?.summary?.total_count;
    const comments = p.comments?.summary?.total_count;
    out.push(row({ site: "facebook", postId: p.id, views: null, likes, comments, link: p.permalink_url, source: "facebook-api" }));
  }
  return out;
}

async function youtubeRows({ env, fetchImpl }) {
  const token = String(env.YOUTUBE_ACCESS_TOKEN || "").trim();
  if (!token) return [row({ site: "youtube", source: "youtube-api", error: "not connected: no YOUTUBE_ACCESS_TOKEN (Shelfline stats usually cover YouTube)" })];
  const out = [];
  const headers = { Authorization: `Bearer ${token}` };
  const ch = await jsonFetch(fetchImpl, "https://www.googleapis.com/youtube/v3/channels?part=contentDetails&mine=true", { headers });
  if (!ch.ok) return [row({ site: "youtube", source: "youtube-api", error: `HTTP ${ch.status}` })];
  const uploads = ch.body?.items?.[0]?.contentDetails?.relatedPlaylists?.uploads;
  if (!uploads) return [row({ site: "youtube", source: "youtube-api", error: "no uploads playlist found" })];
  const items = await jsonFetch(fetchImpl, `https://www.googleapis.com/youtube/v3/playlistItems?part=contentDetails&maxResults=25&playlistId=${encodeURIComponent(uploads)}`, { headers });
  if (!items.ok) return [row({ site: "youtube", source: "youtube-api", error: `HTTP ${items.status}` })];
  const ids = (Array.isArray(items.body.items) ? items.body.items : []).map((i) => i.contentDetails?.videoId).filter(Boolean);
  if (!ids.length) return out;
  const stats = await jsonFetch(fetchImpl, `https://www.googleapis.com/youtube/v3/videos?part=statistics&id=${ids.join(",")}`, { headers });
  if (!stats.ok) return [row({ site: "youtube", source: "youtube-api", error: `HTTP ${stats.status}` })];
  for (const v of Array.isArray(stats.body.items) ? stats.body.items : []) {
    out.push(
      row({
        site: "youtube",
        postId: v.id,
        draftId: null,
        views: v.statistics?.viewCount,
        likes: v.statistics?.likeCount,
        comments: v.statistics?.commentCount,
        watchTimeSeconds: null, // watch time is an analytics-metrics read, not basic statistics
        link: `https://www.youtube.com/watch?v=${v.id}`,
        source: "youtube-api",
      })
    );
  }
  return out;
}

async function pinterestRows({ env, fetchImpl, tenantId = null }) {
  const pinterest = require("./pinterestTenant");
  let login;
  try { login = await pinterest.resolvePinterestCredentials(tenantId, { env, fetchImpl }); }
  catch (error) { return [row({ site: "pinterest", source: "pinterest-api", error: pinterest.pinterestFailure(error).detail })]; }
  if (!login?.accessToken) return [row({ site: "pinterest", source: "pinterest-api", error: "not connected: sign in to Pinterest in Connected accounts" })];
  const base = pinterest.pinterestEnvironment(login.apiEnvironment || env.PINTEREST_API_ENV).apiBase;
  const res = await jsonFetch(fetchImpl, `${base}/pins?page_size=25`, { headers: { Authorization: `Bearer ${login.accessToken}` } });
  if (!res.ok) return [row({ site: "pinterest", source: "pinterest-api", error: `HTTP ${res.status}` })];
  const out = [];
  for (const p of Array.isArray(res.body.items) ? res.body.items : []) {
    out.push(
      row({
        site: "pinterest",
        postId: p.id,
        views: p.metrics?.impression || null,
        likes: null,
        comments: null,
        link: p.link || null,
        source: "pinterest-api",
      })
    );
  }
  return out;
}

/**
 * Gather everything that is really readable right now and save the list.
 * Shelfline first (per-post rows, draftId join), then direct APIs where
 * connected. Everything else becomes an honest blank row.
 */
async function gatherAnalytics({ env = process.env, fetchImpl = fetch, tenantId = null } = {}) {
  const rows = [];

  // 1. Shelfline stats where it has them.
  try {
    await shelfline.loadStoredSettingsIntoEnv(env);
    const stats = await shelfline.getStats(fetchImpl, env);
    if (stats.ok && stats.stats.length) {
      for (const s of stats.stats) {
        rows.push(
          row({
            site: s.site || "shelfline",
            postId: null,
            draftId: s.draftId,
            views: s.views,
            likes: s.likes,
            comments: s.comments,
            watchTimeSeconds: s.watchTimeSeconds,
            link: s.link,
            source: "shelfline",
          })
        );
      }
    } else {
      rows.push(row({ site: "youtube", source: "shelfline", error: stats.reason || "no stats yet from Shelfline" }));
    }
  } catch (err) {
    rows.push(row({ site: "youtube", source: "shelfline", error: clip(err.message, 160) }));
  }

  // 2. Direct reads where connected; honest blanks where not.
  const readers = [instagramRows, facebookRows, youtubeRows, pinterestRows];
  for (const read of readers) {
    try {
      rows.push(...(await read({ env, fetchImpl, tenantId })));
    } catch (err) {
      rows.push(row({ site: "unknown", source: "direct-api", error: clip(err.message, 160) }));
    }
  }

  const saved = await writeStore(rows);
  return saved;
}

module.exports = { DB_PATH, listAnalytics, gatherAnalytics, row, readStore };

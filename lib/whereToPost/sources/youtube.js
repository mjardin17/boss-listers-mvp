// lib/whereToPost/sources/youtube.js
// YouTube Data API v3 — community/channel ideas by item keyword.
// Terms (checked 2026-12-22): free quota (10,000 units/day, 100
// search.list/day), commercial use allowed within the YouTube API Services
// Terms — no long-term bulk storage, no reselling data, no quota
// circumvention. Read-only search of public channel data; no uploads, no
// comments, no joins. Disabled with a clear reason when YOUTUBE_API_KEY is
// missing — no scraping fallback.

const API = "https://www.googleapis.com/youtube/v3/search";

function isYouTubeEnabled(env = process.env) {
  const key = String(env.YOUTUBE_API_KEY || "").trim();
  if (key) return { enabled: true, reason: "YOUTUBE_API_KEY present" };
  return {
    enabled: false,
    reason:
      "YOUTUBE_API_KEY is not set. Create a free Google Cloud API key with YouTube Data API v3 enabled to search channels by item keyword (100 searches/day free).",
  };
}

/** Parse search.list?type=channel results into candidates. */
function parseChannelSearch(json) {
  const items = json?.items || [];
  const out = [];
  for (const it of items) {
    const sn = it?.snippet || {};
    const channelId = it?.id?.channelId || sn?.channelId;
    if (!channelId) continue;
    out.push({
      name: String(sn.title || "").trim(),
      url: `https://www.youtube.com/channel/${channelId}`,
      description: String(sn.description || ""),
      subscribers: null, // search.list does not return counts — shown as "unknown", never guessed
      postsPerDay: null,
      language: sn.defaultLanguage || null,
      source: "youtube_data_api",
    });
  }
  return out;
}

async function searchChannels({ query, env = process.env, fetchImpl = fetch, maxResults = 10 } = {}) {
  const gate = isYouTubeEnabled(env);
  if (!gate.enabled) return { ok: false, disabled: true, reason: gate.reason, candidates: [] };
  const url = `${API}?part=snippet&type=channel&maxResults=${maxResults}&q=${encodeURIComponent(query)}&key=${encodeURIComponent(env.YOUTUBE_API_KEY)}`;
  let res;
  try {
    res = await fetchImpl(url, { headers: { Accept: "application/json" } });
  } catch (err) {
    return { ok: false, disabled: false, reason: `YouTube request failed: ${err && err.message}`, candidates: [] };
  }
  if (res.status === 403) {
    const body = await res.text().catch(() => "");
    const quota = /quota/i.test(body);
    return { ok: false, disabled: false, rateLimited: quota, reason: quota ? "YouTube daily quota exceeded (resets midnight Pacific)." : "YouTube HTTP 403", candidates: [] };
  }
  if (!res.ok) return { ok: false, disabled: false, reason: `YouTube HTTP ${res.status}`, candidates: [] };
  const json = await res.json();
  return { ok: true, candidates: parseChannelSearch(json) };
}

module.exports = { isYouTubeEnabled, searchChannels, parseChannelSearch };

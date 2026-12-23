"use strict";
// lib/videoStatsJoin.js
// Joins real per-post stats (Shelfline GET /api/stats) to video drafts by
// draftId. Views, likes, comments and watch time come only from Shelfline;
// when there are none, every field stays null and the UI says "no stats yet".
// Nothing here invents numbers.

function emptyAgg() {
  return { views: 0, likes: 0, comments: 0, watchTimeSeconds: 0, sites: [], links: [], statCount: 0 };
}

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

/** draftId -> { views, likes, comments, watchTimeSeconds, sites[], links[], statCount } */
function aggregateStatsByDraft(stats = []) {
  const byDraft = new Map();
  for (const s of Array.isArray(stats) ? stats : []) {
    if (!s || !s.draftId) continue;
    const key = String(s.draftId);
    const agg = byDraft.get(key) || emptyAgg();
    agg.views += num(s.views);
    agg.likes += num(s.likes);
    agg.comments += num(s.comments);
    agg.watchTimeSeconds += num(s.watchTimeSeconds);
    if (s.site && !agg.sites.includes(String(s.site))) agg.sites.push(String(s.site));
    if (s.link && !agg.links.includes(String(s.link))) agg.links.push(String(s.link));
    agg.statCount += 1;
    byDraft.set(key, agg);
  }
  return byDraft;
}

/** True when at least one real stat row arrived for this draft. */
function hasStats(agg) {
  return Boolean(agg && agg.statCount > 0);
}

/** True when a real views number arrived (null/undefined never count). */
function hasKnownViews(views) {
  return views !== null && views !== undefined && Number.isFinite(Number(views));
}

/**
 * Click-to-sale rate: sales divided by views, ONLY when views are known.
 * Returns null when views are unknown or zero (never a guessed number).
 */
function clickToSaleRate(salesCount, views) {
  const v = Number(views);
  const s = Number(salesCount);
  if (!Number.isFinite(v) || v <= 0 || !Number.isFinite(s) || s < 0) return null;
  return Math.round((s / v) * 1000) / 1000;
}

/** 0.024 -> "2.4%", null -> null */
function ratePercent(rate) {
  if (rate === null || rate === undefined || rate === "") return null;
  const r = Number(rate);
  if (!Number.isFinite(r)) return null;
  return `${(r * 100).toFixed(1)}%`;
}

/** Best video by views, with the sample size it was picked from. */
function bestVideoByViews(videos = []) {
  const withViews = (Array.isArray(videos) ? videos : []).filter(
    (v) => hasKnownViews(v.views) && Number(v.views) > 0
  );
  if (!withViews.length) return null;
  const best = [...withViews].sort(
    (a, b) => b.views - a.views || b.salesCount - a.salesCount || b.revenue - a.revenue
  )[0];
  return {
    draftId: best.draftId,
    title: best.title,
    channel: best.channel,
    views: best.views,
    salesCount: best.salesCount,
    revenue: best.revenue,
    sampleSize: withViews.length,
  };
}

/** Best video by sales, with the sample size it was picked from. */
function bestVideoBySales(videos = []) {
  const list = Array.isArray(videos) ? videos : [];
  const withSales = list.filter((v) => Number(v.salesCount) > 0);
  if (!withSales.length) return null;
  const best = [...withSales].sort(
    (a, b) => b.revenue - a.revenue || b.salesCount - a.salesCount || (b.views || 0) - (a.views || 0)
  )[0];
  return {
    draftId: best.draftId,
    title: best.title,
    channel: best.channel,
    views: Number.isFinite(Number(best.views)) && Number(best.views) > 0 ? best.views : null,
    salesCount: best.salesCount,
    revenue: best.revenue,
    sampleSize: list.length,
  };
}

/**
 * Join stats onto scoreboard video rows. Returns a new array; rows without
 * stats keep views/likes/comments/watchTimeSeconds null.
 */
function joinStatsToVideos(videos = [], stats = []) {
  const byDraft = aggregateStatsByDraft(stats);
  return (Array.isArray(videos) ? videos : []).map((v) => {
    const agg = byDraft.get(String(v.draftId));
    if (!hasStats(agg)) {
      return {
        ...v,
        views: null,
        likes: null,
        comments: null,
        watchTimeSeconds: null,
        sites: [],
        links: [],
        clickToSaleRate: clickToSaleRate(v.salesCount, null),
      };
    }
    return {
      ...v,
      views: agg.views,
      likes: agg.likes,
      comments: agg.comments,
      watchTimeSeconds: agg.watchTimeSeconds,
      sites: agg.sites,
      links: agg.links,
      clickToSaleRate: clickToSaleRate(v.salesCount, agg.views),
    };
  });
}

module.exports = {
  aggregateStatsByDraft,
  hasStats,
  hasKnownViews,
  clickToSaleRate,
  ratePercent,
  bestVideoByViews,
  bestVideoBySales,
  joinStatsToVideos,
};

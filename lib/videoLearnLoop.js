"use strict";
// lib/videoLearnLoop.js
// Rules-only learn loop for CHANNEL GROWTH (zero paid AI).
// Reads the video scoreboard and produces plain-English suggestions ONLY when
// a group has at least 5 real sales (MIN_GROUP_SALES = 5).
// Also exposes bestDaysOverall and bestDaysByChannel for the Weekly Calendar.

const { extractDayAndHour, DEFAULT_TIMEZONE } = require("./videoScoreboard");
const { hasKnownViews } = require("./videoStatsJoin");

const MIN_GROUP_SALES = 5;
// Views and watch time exist for every counted post, so view rules need at
// least 5 POSTS in a group before saying anything (sales rules keep 5 sales).
const MIN_GROUP_POSTS = 5;
const MIN_VIEWS_RATIO = 1.5;
const MIN_WATCH_RATIO = 1.5;

function timeBucketForHour(hour) {
  const h = Number(hour);
  if (!Number.isFinite(h)) return null;
  if (h >= 5 && h <= 11) return "morning";
  if (h >= 12 && h <= 16) return "afternoon";
  if (h >= 17 && h <= 22) return "evening";
  return "night";
}

function isWeekendDay(dayIndex) {
  return dayIndex === 0 || dayIndex === 6;
}

function formatMultiplier(ratio) {
  if (!Number.isFinite(ratio) || ratio <= 0) return "";
  const rounded = Math.round(ratio * 10) / 10;
  return Number.isInteger(rounded) ? `${rounded}x` : `${rounded.toFixed(1)}x`;
}

function formatPlural(format) {
  return format === "walkthrough" ? "walkthroughs" : "shorts";
}

function addToGroup(map, key, meta, video) {
  const cur = map.get(key) || {
    ...meta,
    videoCount: 0,
    salesCount: 0,
    revenue: 0,
  };
  cur.videoCount += 1;
  cur.salesCount += Number(video.salesCount || 0);
  cur.revenue = Math.round((cur.revenue + Number(video.revenue || 0)) * 100) / 100;
  map.set(key, cur);
  return cur;
}

function avgSales(group) {
  return group && group.videoCount > 0 ? group.salesCount / group.videoCount : 0;
}

function addToViewGroup(map, key, meta, video, views, watch) {
  const cur = map.get(key) || { ...meta, videoCount: 0, viewsSum: 0, watchSum: 0, salesCount: 0 };
  cur.videoCount += 1;
  cur.viewsSum += views;
  cur.watchSum += watch;
  cur.salesCount += Number(video.salesCount || 0);
  map.set(key, cur);
  return cur;
}

function avgViews(group) {
  return group && group.videoCount > 0 ? group.viewsSum / group.videoCount : 0;
}

function avgWatch(group) {
  return group && group.videoCount > 0 ? group.watchSum / group.videoCount : 0;
}

/**
 * Analyze a video scoreboard with deterministic rules only.
 * Never produces a suggestion unless the winning group has >= minGroupSales (default 5).
 */
function analyzeVideoScoreboard(scoreboard, { minGroupSales = MIN_GROUP_SALES, minGroupPosts = MIN_GROUP_POSTS, timeZone } = {}) {
  const videos = Array.isArray(scoreboard?.videos) ? scoreboard.videos : [];
  const tz = timeZone || scoreboard?.timeZone || DEFAULT_TIMEZONE;
  const viewMinPosts = minGroupPosts;

  const slotGroups = new Map();       // channel|format|dayIndex|bucket
  const weekendByCF = new Map();      // channel|format -> weekend stats
  const otherByCF = new Map();        // channel|format -> all stats
  const channelGroups = new Map();    // channel
  const formatGroups = new Map();     // format
  const itemTypeGroups = new Map();   // itemType
  const dayOverallGroups = new Map(); // dayIndex
  const dayByChannelGroups = new Map(); // channel|dayIndex
  const slotViewGroups = new Map();   // channel|format|dayIndex|bucket (only posts with counted views)
  const cfViewGroups = new Map();     // channel|format (views known)
  const formatWatchGroups = new Map(); // format (views known)

  for (const v of videos) {
    const channel = v.channel || "Unassigned";
    const format = v.format === "walkthrough" ? "walkthrough" : "short";
    const primaryType = (Array.isArray(v.itemTypes) && v.itemTypes[0]) || "Other";

    addToGroup(channelGroups, channel, { channel }, v);
    addToGroup(formatGroups, format, { format }, v);
    addToGroup(itemTypeGroups, primaryType, { itemType: primaryType }, v);

    const slot = extractDayAndHour(v.postedAt, tz);
    if (slot) {
      const bucket = timeBucketForHour(slot.hour);
      addToGroup(dayOverallGroups, String(slot.dayIndex), { dayIndex: slot.dayIndex, dayName: slot.dayName }, v);
      addToGroup(
        dayByChannelGroups,
        `${channel}|${slot.dayIndex}`,
        { channel, dayIndex: slot.dayIndex, dayName: slot.dayName },
        v
      );

      const cfKey = `${channel}|${format}`;
      addToGroup(otherByCF, cfKey, { channel, format }, v);
      if (isWeekendDay(slot.dayIndex)) {
        addToGroup(weekendByCF, cfKey, { channel, format }, v);
      }
      if (bucket) {
        const slotKey = `${channel}|${format}|${slot.dayIndex}|${bucket}`;
        addToGroup(
          slotGroups,
          slotKey,
          {
            channel,
            format,
            dayIndex: slot.dayIndex,
            dayName: slot.dayName,
            timeBucket: bucket,
          },
          v
        );
        if (hasKnownViews(v.views)) {
          addToViewGroup(
            slotViewGroups,
            slotKey,
            {
              channel,
              format,
              dayIndex: slot.dayIndex,
              dayName: slot.dayName,
              timeBucket: bucket,
            },
            v,
            Number(v.views),
            Number(v.watchTimeSeconds) || 0
          );
        }
      }
    }

    // Views and watch time (only when Shelfline counted real views)
    if (hasKnownViews(v.views)) {
      const views = Number(v.views);
      const watch = Number(v.watchTimeSeconds) || 0;
      addToViewGroup(cfViewGroups, `${channel}|${format}`, { channel, format }, v, views, watch);
      addToViewGroup(formatWatchGroups, format, { format }, v, views, watch);
    }
  }

  const sortGroups = (list) =>
    [...list].sort((a, b) => avgSales(b) - avgSales(a) || b.salesCount - a.salesCount || b.revenue - a.revenue);

  // Best days with >= minGroupSales (used by Weekly Calendar)
  const bestDaysOverall = sortGroups(
    [...dayOverallGroups.values()].filter((g) => g.salesCount >= minGroupSales)
  ).map((g) => ({
    dayIndex: g.dayIndex,
    dayName: g.dayName,
    salesCount: g.salesCount,
    videoCount: g.videoCount,
    avgSalesPerVideo: Math.round(avgSales(g) * 100) / 100,
    revenue: g.revenue,
  }));

  const bestDaysByChannel = {};
  for (const g of sortGroups([...dayByChannelGroups.values()].filter((x) => x.salesCount >= minGroupSales))) {
    if (!bestDaysByChannel[g.channel]) bestDaysByChannel[g.channel] = [];
    bestDaysByChannel[g.channel].push({
      dayIndex: g.dayIndex,
      dayName: g.dayName,
      salesCount: g.salesCount,
      videoCount: g.videoCount,
      avgSalesPerVideo: Math.round(avgSales(g) * 100) / 100,
      revenue: g.revenue,
    });
  }

  const suggestions = [];

  // Rule 1: Best Channel + Format + Day/Time slot (>= minGroupSales)
  const qualifiedSlots = sortGroups(
    [...slotGroups.values()].filter((g) => g.salesCount >= minGroupSales)
  );
  if (qualifiedSlots.length) {
    const top = qualifiedSlots[0];
    const cfKey = `${top.channel}|${top.format}`;
    const weekend = weekendByCF.get(cfKey);
    const allCF = otherByCF.get(cfKey);
    const topAvg = avgSales(top);
    const label = `${top.channel} ${formatPlural(top.format)} posted ${top.dayName} ${top.timeBucket}`;

    let text = null;
    let salesMult = null;
    if (!isWeekendDay(top.dayIndex) && weekend && weekend.videoCount > 0) {
      const weekendAvg = avgSales(weekend);
      if (weekendAvg > 0 && topAvg / weekendAvg >= 1.5) {
        salesMult = formatMultiplier(topAvg / weekendAvg);
        text = `${label} sold ${salesMult} more than weekend ones (${top.salesCount} sales across ${top.videoCount} video${top.videoCount === 1 ? "" : "s"}).`;
      } else if (weekendAvg === 0) {
        text = `${label} brought ${top.salesCount} sales while weekend ones brought none.`;
      }
    }

    if (!text && allCF && allCF.videoCount > top.videoCount) {
      const restCount = allCF.videoCount - top.videoCount;
      const restSales = allCF.salesCount - top.salesCount;
      const restAvg = restCount > 0 ? restSales / restCount : 0;
      if (restAvg > 0 && topAvg / restAvg >= 1.5) {
        salesMult = formatMultiplier(topAvg / restAvg);
        text = `${label} sold ${salesMult} more per video than other times (${top.salesCount} sales across ${top.videoCount} video${top.videoCount === 1 ? "" : "s"}).`;
      }
    }

    if (!text) {
      text = `${label} brought ${top.salesCount} sales ($${top.revenue.toFixed(2)}) across ${top.videoCount} video${top.videoCount === 1 ? "" : "s"}.`;
    }

    suggestions.push({
      id: `slot:${top.channel}:${top.format}:${top.dayIndex}:${top.timeBucket}`,
      kind: "day_time_slot",
      text,
      multiplier: salesMult,
      channel: top.channel,
      format: top.format,
      dayIndex: top.dayIndex,
      dayName: top.dayName,
      timeBucket: top.timeBucket,
      salesCount: top.salesCount,
      videoCount: top.videoCount,
      revenue: top.revenue,
    });
  }

  // Rule 2: Channel comparison (>= minGroupSales)
  const channels = sortGroups([...channelGroups.values()]);
  if (channels.length >= 2 && channels[0].salesCount >= minGroupSales) {
    const best = channels[0];
    const runner = channels[1];
    const bestAvg = avgSales(best);
    const runnerAvg = avgSales(runner);
    let text = null;
    if (runnerAvg > 0 && bestAvg / runnerAvg >= 1.4) {
      text = `${best.channel} videos sold ${formatMultiplier(bestAvg / runnerAvg)} more per video than ${runner.channel} videos (${best.salesCount} sales vs ${runner.salesCount}).`;
    } else if (runnerAvg === 0) {
      text = `${best.channel} videos brought ${best.salesCount} sales ($${best.revenue.toFixed(2)}) while ${runner.channel} has no attributed sales yet.`;
    }
    if (text) {
      suggestions.push({
        id: `channel:${best.channel}`,
        kind: "channel",
        text,
        channel: best.channel,
        salesCount: best.salesCount,
        videoCount: best.videoCount,
        revenue: best.revenue,
      });
    }
  }

  // Rule 3: Short vs Walkthrough format (>= minGroupSales)
  const formats = sortGroups([...formatGroups.values()]);
  if (formats.length >= 2 && formats[0].salesCount >= minGroupSales) {
    const best = formats[0];
    const other = formats[1];
    const bestAvg = avgSales(best);
    const otherAvg = avgSales(other);
    const bestName = best.format === "walkthrough" ? "Walkthroughs" : "Shorts";
    const otherName = other.format === "walkthrough" ? "walkthroughs" : "shorts";
    if (otherAvg > 0 && bestAvg / otherAvg >= 1.4) {
      suggestions.push({
        id: `format:${best.format}`,
        kind: "format",
        text: `${bestName} sold ${formatMultiplier(bestAvg / otherAvg)} more per video than ${otherName} (${best.salesCount} sales across ${best.videoCount} video${best.videoCount === 1 ? "" : "s"}).`,
        format: best.format,
        salesCount: best.salesCount,
        videoCount: best.videoCount,
        revenue: best.revenue,
      });
    } else if (otherAvg === 0) {
      suggestions.push({
        id: `format:${best.format}`,
        kind: "format",
        text: `${bestName} brought ${best.salesCount} sales ($${best.revenue.toFixed(2)}) while ${otherName} brought none yet.`,
        format: best.format,
        salesCount: best.salesCount,
        videoCount: best.videoCount,
        revenue: best.revenue,
      });
    }
  }

  // Rule 4: Best item type (>= minGroupSales)
  const types = sortGroups([...itemTypeGroups.values()]);
  if (types.length >= 1 && types[0].salesCount >= minGroupSales) {
    const best = types[0];
    const other = types[1];
    let text = `${best.itemType} videos led with ${best.salesCount} sales ($${best.revenue.toFixed(2)}).`;
    if (other && avgSales(other) > 0 && avgSales(best) / avgSales(other) >= 1.4) {
      text = `${best.itemType} videos sold ${formatMultiplier(avgSales(best) / avgSales(other))} more per video than ${other.itemType} videos.`;
    }
    suggestions.push({
      id: `item_type:${best.itemType}`,
      kind: "item_type",
      text,
      itemType: best.itemType,
      salesCount: best.salesCount,
      videoCount: best.videoCount,
      revenue: best.revenue,
    });
  }

  // Rule 5: views by slot — needs at least minGroupPosts POSTS with real
  // counted views in the group (no sales needed). When the same slot already
  // won on sales, one combined sentence says both.
  const salesSlotById = new Map(qualifiedSlots.map((g) => [`slot:${g.channel}:${g.format}:${g.dayIndex}:${g.timeBucket}`, g]));
  const qualifiedViewSlots = [...slotViewGroups.values()]
    .filter((g) => g.videoCount >= viewMinPosts && g.viewsSum > 0)
    .sort((a, b) => avgViews(b) - avgViews(a) || b.viewsSum - a.viewsSum);
  let combinedSalesId = null;
  if (qualifiedViewSlots.length) {
    const top = qualifiedViewSlots[0];
    const salesId = `slot:${top.channel}:${top.format}:${top.dayIndex}:${top.timeBucket}`;
    const cfViews = cfViewGroups.get(`${top.channel}|${top.format}`);
    const restViews = cfViews ? cfViews.viewsSum - top.viewsSum : 0;
    const restCount = cfViews ? cfViews.videoCount - top.videoCount : 0;
    const restAvg = restCount > 0 ? restViews / restCount : 0;
    const topAvg = avgViews(top);
    const label = `${top.channel} ${formatPlural(top.format)} posted ${top.dayName} ${top.timeBucket}`;
    if (restAvg > 0 && topAvg / restAvg >= MIN_VIEWS_RATIO) {
      const vMult = formatMultiplier(topAvg / restAvg);
      const salesSuggestion = salesSlotById.has(salesId)
        ? suggestions.find((s) => s.id === salesId)
        : null;
      if (salesSuggestion && typeof salesSuggestion.multiplier === "string") {
        combinedSalesId = salesId;
        suggestions.push({
          id: `slot_views_sales:${top.channel}:${top.format}:${top.dayIndex}:${top.timeBucket}`,
          kind: "day_time_slot_views_sales",
          text: `${label} gets ${vMult} the views and ${salesSuggestion.multiplier} the sales (${top.viewsSum} views, ${top.salesCount} sales across ${top.videoCount} videos).`,
          channel: top.channel,
          format: top.format,
          dayIndex: top.dayIndex,
          dayName: top.dayName,
          timeBucket: top.timeBucket,
          views: top.viewsSum,
          viewsPerVideo: Math.round(topAvg),
          salesCount: top.salesCount,
          videoCount: top.videoCount,
          revenue: top.revenue,
        });
      } else if (!salesSuggestion) {
        suggestions.push({
          id: `slot_views:${top.channel}:${top.format}:${top.dayIndex}:${top.timeBucket}`,
          kind: "day_time_slot_views",
          text: `${label} gets ${vMult} the views (${top.viewsSum} views across ${top.videoCount} videos).`,
          channel: top.channel,
          format: top.format,
          dayIndex: top.dayIndex,
          dayName: top.dayName,
          timeBucket: top.timeBucket,
          views: top.viewsSum,
          viewsPerVideo: Math.round(topAvg),
          videoCount: top.videoCount,
        });
      }
    }
  }
  // The combined sentence replaces the sales-only one for the same slot.
  if (combinedSalesId) {
    const idx = suggestions.findIndex((s) => s.id === combinedSalesId);
    if (idx >= 0) suggestions.splice(idx, 1);
  }

  // Rule 6: watch time by format — needs at least minGroupPosts posts with
  // real counted watch time. "Walkthroughs hold viewers about 2.1x longer."
  const watchFormats = [...formatWatchGroups.values()]
    .filter((g) => g.videoCount >= viewMinPosts && g.watchSum > 0)
    .sort((a, b) => avgWatch(b) - avgWatch(a) || b.watchSum - a.watchSum);
  if (watchFormats.length >= 2) {
    const best = watchFormats[0];
    const other = watchFormats[1];
    const bestAvg = avgWatch(best);
    const otherAvg = avgWatch(other);
    if (otherAvg > 0 && bestAvg / otherAvg >= MIN_WATCH_RATIO) {
      suggestions.push({
        id: `watch:${best.format}`,
        kind: "watch_time",
        text: `${best.format === "walkthrough" ? "Walkthroughs" : "Shorts"} hold viewers about ${formatMultiplier(bestAvg / otherAvg)} longer than ${formatPlural(other.format)} (${Math.round(bestAvg)}s average watch time vs ${Math.round(otherAvg)}s).`,
        format: best.format,
        avgWatchSeconds: Math.round(bestAvg),
        videoCount: best.videoCount,
      });
    }
  }

  const trimmed = suggestions.slice(0, 5);
  const enoughData = trimmed.length > 0;

  return {
    minGroupSales,
    enoughData,
    suggestions: trimmed,
    bestDaysOverall,
    bestDaysByChannel,
    statusText: enoughData
      ? trimmed[0].text
      : `Not enough sales yet — need at least ${minGroupSales} sales in a group before suggesting what to post.`,
  };
}

function formatSuggestionsForBuddy(analysis) {
  if (!analysis || !analysis.enoughData || !Array.isArray(analysis.suggestions) || !analysis.suggestions.length) {
    return (
      analysis?.statusText ||
      `Not enough sales yet — need at least ${MIN_GROUP_SALES} sales in a group before suggesting what to post.`
    );
  }
  return analysis.suggestions.map((s) => s.text).join(" ");
}

module.exports = {
  MIN_GROUP_SALES,
  MIN_GROUP_POSTS,
  timeBucketForHour,
  analyzeVideoScoreboard,
  formatSuggestionsForBuddy,
};

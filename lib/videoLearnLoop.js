"use strict";
// lib/videoLearnLoop.js
// Rules-only learn loop for CHANNEL GROWTH (zero paid AI).
// Reads the video scoreboard and produces plain-English suggestions ONLY when
// a group has at least 5 real sales (MIN_GROUP_SALES = 5).
// Also exposes bestDaysOverall and bestDaysByChannel for the Weekly Calendar.

const { extractDayAndHour, DEFAULT_TIMEZONE } = require("./videoScoreboard");

const MIN_GROUP_SALES = 5;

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

/**
 * Analyze a video scoreboard with deterministic rules only.
 * Never produces a suggestion unless the winning group has >= minGroupSales (default 5).
 */
function analyzeVideoScoreboard(scoreboard, { minGroupSales = MIN_GROUP_SALES, timeZone } = {}) {
  const videos = Array.isArray(scoreboard?.videos) ? scoreboard.videos : [];
  const tz = timeZone || scoreboard?.timeZone || DEFAULT_TIMEZONE;

  const slotGroups = new Map();       // channel|format|dayIndex|bucket
  const weekendByCF = new Map();      // channel|format -> weekend stats
  const otherByCF = new Map();        // channel|format -> all stats
  const channelGroups = new Map();    // channel
  const formatGroups = new Map();     // format
  const itemTypeGroups = new Map();   // itemType
  const dayOverallGroups = new Map(); // dayIndex
  const dayByChannelGroups = new Map(); // channel|dayIndex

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
      }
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
    if (!isWeekendDay(top.dayIndex) && weekend && weekend.videoCount > 0) {
      const weekendAvg = avgSales(weekend);
      if (weekendAvg > 0 && topAvg / weekendAvg >= 1.5) {
        const mult = formatMultiplier(topAvg / weekendAvg);
        text = `${label} sold ${mult} more than weekend ones (${top.salesCount} sales across ${top.videoCount} video${top.videoCount === 1 ? "" : "s"}).`;
      } else if (weekendAvg === 0) {
        text = `${label} brought ${top.salesCount} sales while weekend ones brought none.`;
      }
    }

    if (!text && allCF && allCF.videoCount > top.videoCount) {
      const restCount = allCF.videoCount - top.videoCount;
      const restSales = allCF.salesCount - top.salesCount;
      const restAvg = restCount > 0 ? restSales / restCount : 0;
      if (restAvg > 0 && topAvg / restAvg >= 1.5) {
        const mult = formatMultiplier(topAvg / restAvg);
        text = `${label} sold ${mult} more per video than other times (${top.salesCount} sales across ${top.videoCount} video${top.videoCount === 1 ? "" : "s"}).`;
      }
    }

    if (!text) {
      text = `${label} brought ${top.salesCount} sales ($${top.revenue.toFixed(2)}) across ${top.videoCount} video${top.videoCount === 1 ? "" : "s"}.`;
    }

    suggestions.push({
      id: `slot:${top.channel}:${top.format}:${top.dayIndex}:${top.timeBucket}`,
      kind: "day_time_slot",
      text,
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

  const trimmed = suggestions.slice(0, 4);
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
  timeBucketForHour,
  analyzeVideoScoreboard,
  formatSuggestionsForBuddy,
};

"use strict";
// lib/youtubeChannels.js
// YouTube channel picker helpers for video drafts.
//
// Real data only: picker options come from the connected YouTube vault slots
// (lib/supabaseCredentials.listYouTubeChannels — one row per channel, safe
// metadata only, never tokens) merged with the Shelfline channel registry
// (lib/channelVideos — Cards, Diecast, plus any channel Josh adds).
// Nothing here posts, uploads, or touches tokens. A pick is stored on the
// video draft and can be changed any time; publishing still needs Josh's
// approval in Shelfline.

const { detectCategory } = require("./stockCommercials");

function cleanString(value, max = 300) {
  return String(value || "").trim().slice(0, max);
}

function normalizeMappingKey(value) {
  return String(value || "").trim().toLowerCase().replace(/[\s-]+/g, "_");
}

/**
 * Normalize one vault/registry/status row into a safe picker option.
 * Accepts: vault rows {channelId, channelTitle, ...}, status rows
 * {channelId, channelTitle, status}, registry channels
 * {id, name, youtubeChannelId, group, niche, status}.
 * Returns null when there is no usable id + title. Never returns tokens.
 */
function normalizeYouTubeChannel(row) {
  if (!row || typeof row !== "object") return null;
  const channelId = cleanString(row.channelId || row.youtubeChannelId || row.id || "", 200);
  const channelTitle = cleanString(row.channelTitle || row.name || row.accountIdentifier || "", 200);
  if (!channelId || !channelTitle) return null;
  return {
    channelId,
    channelTitle,
    channelThumbnailUrl: cleanString(row.channelThumbnailUrl || row.thumbnailUrl || "", 500) || null,
    channelSubscriberCount: row.channelSubscriberCount != null ? String(row.channelSubscriberCount) : null,
    status: cleanString(row.status || "connected", 40) || "connected",
    group: cleanString(row.group || "", 80) || null,
    niche: cleanString(row.niche || "", 80) || null,
  };
}

/** Normalize + dedupe (by channelId) + sort (by title) a list of rows. */
function normalizeYouTubeChannels(rows) {
  const seen = new Set();
  const out = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    const channel = normalizeYouTubeChannel(row);
    if (!channel || seen.has(channel.channelId)) continue;
    seen.add(channel.channelId);
    out.push(channel);
  }
  out.sort((a, b) => a.channelTitle.localeCompare(b.channelTitle));
  return out;
}

/**
 * Merge connected YouTube channels with registry channels into picker
 * options. YouTube channels win; a registry channel is skipped when its
 * youtubeChannelId or name already matches a YouTube channel.
 */
function mergeChannelOptions({ youtubeChannels = [], registryChannels = [] } = {}) {
  const youtube = normalizeYouTubeChannels(youtubeChannels);
  const titles = new Set(youtube.map((c) => c.channelTitle.toLowerCase()));
  const ids = new Set(youtube.map((c) => c.channelId));
  const merged = youtube.map((c) => ({ ...c, source: "youtube" }));
  for (const row of Array.isArray(registryChannels) ? registryChannels : []) {
    const channel = normalizeYouTubeChannel(row);
    if (!channel) continue;
    if (ids.has(channel.channelId) || titles.has(channel.channelTitle.toLowerCase())) continue;
    ids.add(channel.channelId);
    titles.add(channel.channelTitle.toLowerCase());
    merged.push({ ...channel, source: "registry" });
  }
  merged.sort((a, b) => a.channelTitle.localeCompare(b.channelTitle));
  return merged;
}

/** Look up the mapped channel group for a category key (editable mapping). */
function channelGroupForCategory(category, mapping) {
  const map = mapping && typeof mapping === "object" ? mapping : {};
  const key = normalizeMappingKey(category);
  if (!key) return null;
  if (map[key]) return map[key];
  // Tolerate mapping keys saved with different casing/spacing.
  for (const [k, v] of Object.entries(map)) {
    if (normalizeMappingKey(k) === key) return v;
  }
  return null;
}

function matchChannelForGroup(group, channels) {
  const list = Array.isArray(channels) ? channels : [];
  if (!group) return null;
  const wanted = String(group).trim().toLowerCase();
  if (!wanted) return null;
  return (
    list.find((c) => String(c.channelTitle || "").trim().toLowerCase() === wanted) ||
    list.find((c) => String(c.channelTitle || "").trim().toLowerCase().includes(wanted)) ||
    list.find((c) => String(c.group || "").trim().toLowerCase() === wanted) ||
    list.find((c) => String(c.niche || "").trim().toLowerCase() === wanted) ||
    null
  );
}

/**
 * Default YouTube channel for one category: the editable category mapping
 * decides the group, then the group is matched to a real connected channel.
 * Returns null when the category has no mapping or no channel matches —
 * Josh picks in that case, nothing is guessed.
 */
function defaultChannelForCategory(category, channels, mapping) {
  const group = channelGroupForCategory(category, mapping);
  if (!group) return null;
  return matchChannelForGroup(group, channels);
}

/**
 * Default YouTube channel for a draft's items: explicit category/lane keys
 * first (same order as lib/channelVideos), then generic detection
 * (cards -> trading_cards mapping, diecast -> diecast mapping).
 */
function defaultChannelForItems(items, channels, mapping) {
  const list = Array.isArray(items) ? items : items ? [items] : [];
  if (!list.length) return null;
  const first = list[0] || {};
  const rawKeys = [first.category, first.lane, first.stockCategory, first.niche]
    .map(normalizeMappingKey)
    .filter(Boolean);
  for (const key of rawKeys) {
    const hit = defaultChannelForCategory(key, channels, mapping);
    if (hit) return hit;
  }
  const detected = detectCategory(first);
  const fallbackKeys =
    detected === "cards"
      ? ["trading_cards", "pokemon", "cards"]
      : detected === "diecast"
        ? ["diecast", "hot_wheels", "diecast_cars"]
        : [];
  for (const key of fallbackKeys) {
    const hit = defaultChannelForCategory(key, channels, mapping);
    if (hit) return hit;
  }
  return null;
}

/**
 * The channel a draft currently goes to: its stored pick when that channel
 * still exists, otherwise the category default, otherwise the draft's
 * Shelfline channel name match, otherwise null (Josh picks).
 */
function resolveDraftChannel({ draft, channels, mapping } = {}) {
  const list = Array.isArray(channels) ? channels : [];
  const storedId = cleanString(draft?.youtubeChannelId || draft?.youtubeChannel?.channelId || "", 200);
  if (storedId) {
    const stored = list.find((c) => c.channelId === storedId) || null;
    if (stored) return { channel: stored, source: draft.youtubeChannelSource || "manual" };
  }
  const byDefault = defaultChannelForItems(draft?.items || [], list, mapping);
  if (byDefault) return { channel: byDefault, source: "category-default" };
  const shelflineName = cleanString(draft?.channel?.name || "", 200);
  if (shelflineName) {
    const matched = matchChannelForGroup(shelflineName, list);
    if (matched) return { channel: matched, source: "category-default" };
  }
  return { channel: null, source: null };
}

/** Validate a manual pick against the real channel options. */
function validateChannelPick(channelId, channels) {
  const id = cleanString(channelId, 200);
  if (!id) return { ok: false, error: "Pick a YouTube channel first." };
  const list = Array.isArray(channels) ? channels : [];
  const channel = list.find((c) => c.channelId === id) || null;
  if (!channel) {
    return { ok: false, error: "That YouTube channel is not connected. Pick one of the connected channels." };
  }
  return { ok: true, channel };
}

/**
 * Build the draft update that stores a channel pick with the draft.
 * source: "manual" (Josh picked) or "category-default" (picked from the
 * item category). The pick is always changeable afterwards.
 */
function buildDraftChannelUpdate(draft, channel, { source = "manual" } = {}) {
  const normalized = normalizeYouTubeChannel(channel);
  if (!normalized) throw new Error("That YouTube channel is not connected. Pick one of the connected channels.");
  return {
    youtubeChannel: {
      channelId: normalized.channelId,
      channelTitle: normalized.channelTitle,
      channelThumbnailUrl: normalized.channelThumbnailUrl,
      channelSubscriberCount: normalized.channelSubscriberCount,
      status: normalized.status,
    },
    youtubeChannelId: normalized.channelId,
    youtubeChannelTitle: normalized.channelTitle,
    youtubeChannelSource: source === "category-default" ? "category-default" : "manual",
    youtubeChannelUpdatedAt: new Date().toISOString(),
  };
}

/** Plain-words label for the picker ("Cards channel", etc.). */
function draftChannelLabel(draft, channels) {
  const { channel } = resolveDraftChannel({ draft, channels, mapping: draft?.categoryMapping });
  if (channel) return channel.channelTitle;
  if (draft?.youtubeChannelTitle) return draft.youtubeChannelTitle;
  if (draft?.channel?.name) return draft.channel.name;
  return "Not picked yet";
}

module.exports = {
  normalizeYouTubeChannel,
  normalizeYouTubeChannels,
  mergeChannelOptions,
  normalizeMappingKey,
  channelGroupForCategory,
  defaultChannelForCategory,
  defaultChannelForItems,
  resolveDraftChannel,
  validateChannelPick,
  buildDraftChannelUpdate,
  draftChannelLabel,
};

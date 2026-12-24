"use strict";
// lib/channelVideos.js
// Channel registry for JOB-CHANNEL-VIDEOS: YouTube channels Joshua connects in Shelfline.
// BossListers holds only channel metadata (id, name, niche, status) — never YouTube tokens.
// Channel connections live in Shelfline; BossListers reads them via GET /api/channels/list.
// Category -> channel group mapping is editable in BossListers settings.
// Data lives in DATA_DIR/channelVideos.json (gitignored, like the store pattern in lib/store.js).

const fs = require("fs-extra");
const path = require("path");
const { randomUUID } = require("node:crypto");
const { detectCategory } = require("./stockCommercials");

const DATA_DIR = process.env.DATA_DIR || path.join(process.cwd(), "data");
const DB_PATH = path.join(DATA_DIR, "channelVideos.json");

// Default channel groups in Shelfline: Cards, Diecast, Main.
// Joshua's rule: trading cards -> Cards channel; Hot Wheels/diecast -> Diecast channel.
// Everything else -> no default (he picks).
const DEFAULT_CHANNELS = [
  {
    id: randomUUID(),
    name: "Cards",
    niche: "cards",
    styleNotes: "Trading cards (Pokemon, sports, other cards). Close-ups of card front/back, set and number visible.",
    defaultTags: ["#tradingcards", "#pokecards", "#sportscards", "#cardcollecting"],
    defaultDescriptionFooter: "Sold prices are suggestions only, not appraisals. Check the listing for real sold data.",
    youtubeChannelId: null,
    status: "not_connected",
    group: "Cards",
  },
  {
    id: randomUUID(),
    name: "Diecast",
    niche: "diecast",
    styleNotes: "Hot Wheels and other diecast cars. Show the car, the card, the casting details.",
    defaultTags: ["#hotwheels", "#diecast", "#diecastcars", "#hwcollectors"],
    defaultDescriptionFooter: "Sold prices are suggestions only, not appraisals. Check the listing for real sold data.",
    youtubeChannelId: null,
    status: "not_connected",
    group: "Diecast",
  },
];

// Default category -> channel group mapping.
// Cards/trading cards -> "Cards"; Hot Wheels/diecast -> "Diecast"; everything else -> null (no default).
const DEFAULT_CATEGORY_MAPPING = {
  "trading_cards": "Cards",
  "pokemon": "Cards",
  "sports_cards": "Cards",
  "other_cards": "Cards",
  "hot_wheels": "Diecast",
  "diecast": "Diecast",
  "diecast_cars": "Diecast",
};

let memory = null;
let initialized = false;

async function ensureInitialized() {
  if (initialized) return;
  await fs.ensureDir(DATA_DIR);
  let seed = null;
  try {
    memory = await fs.readJson(DB_PATH);
    seed = memory;
  } catch {
    memory = { channels: [], categoryMapping: {} };
    seed = memory;
  }
  // Seed default channels if none exist.
  if (!Array.isArray(seed.channels) || seed.channels.length === 0) {
    memory.channels = DEFAULT_CHANNELS;
  }
  // Seed default category mapping if none exists (empty object counts as none).
  if (!seed.categoryMapping || typeof seed.categoryMapping !== "object" || Object.keys(seed.categoryMapping).length === 0) {
    memory.categoryMapping = DEFAULT_CATEGORY_MAPPING;
  }
  await saveFile();
  initialized = true;
}

async function saveFile() {
  await fs.writeJson(DB_PATH, memory, { spaces: 2 });
}

function clone(obj) { return JSON.parse(JSON.stringify(obj)); }

async function listChannels() {
  await ensureInitialized();
  return clone(memory.channels || []);
}

async function getChannel(channelId) {
  await ensureInitialized();
  return clone((memory.channels || []).find((c) => c.id === channelId) || null);
}

async function saveChannel(channel) {
  await ensureInitialized();
  const existing = (memory.channels || []).findIndex((c) => c.id === channel.id);
  const next = { ...channel, updatedAt: new Date().toISOString() };
  if (existing >= 0) {
    memory.channels[existing] = next;
  } else {
    memory.channels.push({ ...next, id: next.id || randomUUID(), createdAt: new Date().toISOString() });
  }
  await saveFile();
  return clone(next);
}

async function deleteChannel(channelId) {
  await ensureInitialized();
  memory.channels = (memory.channels || []).filter((c) => c.id !== channelId);
  await saveFile();
  return true;
}

async function updateChannelStatus(channelId, status) {
  await ensureInitialized();
  const channel = (memory.channels || []).find((c) => c.id === channelId);
  if (!channel) return null;
  channel.status = status;
  channel.updatedAt = new Date().toISOString();
  await saveFile();
  return clone(channel);
}

async function updateChannelConnection(channelId, youtubeChannelId, status) {
  await ensureInitialized();
  const channel = (memory.channels || []).find((c) => c.id === channelId);
  if (!channel) return null;
  channel.youtubeChannelId = youtubeChannelId;
  channel.status = status;
  channel.updatedAt = new Date().toISOString();
  await saveFile();
  return clone(channel);
}

async function getCategoryMapping() {
  await ensureInitialized();
  // If the mapping ended up empty (e.g. file was written with {} before defaults
  // were added), seed it now.
  if (!memory.categoryMapping || Object.keys(memory.categoryMapping).length === 0) {
    memory.categoryMapping = DEFAULT_CATEGORY_MAPPING;
    await saveFile();
  }
  return clone(memory.categoryMapping || {});
}

async function saveCategoryMapping(mapping) {
  await ensureInitialized();
  memory.categoryMapping = mapping;
  await saveFile();
  return clone(memory.categoryMapping);
}

async function channelGroupForCategory(category) {
  const mapping = await getCategoryMapping();
  return mapping[category] || null;
}

function normalizeMappingKey(value) {
  return String(value || "").trim().toLowerCase().replace(/[\s-]+/g, "_");
}

/**
 * Resolve the target channel from the saved channel registry (never hard-coding
 * renamed channel names):
 *   1. Checks explicit category/lane/stockCategory against categoryMapping.
 *   2. Falls back to generic item detection (cards -> trading_cards mapping,
 *      diecast -> diecast mapping).
 *   3. Returns the live channel record matching that group or niche, so renaming
 *      "Cards" or "Diecast" in settings automatically flows into every draft.
 */
async function resolveChannelForItems(items) {
  const list = Array.isArray(items) ? items : items ? [items] : [];
  if (!list.length) return null;
  const first = list[0] || {};
  const [channels, mapping] = await Promise.all([listChannels(), getCategoryMapping()]);

  const rawKeys = [first.category, first.lane, first.stockCategory, first.niche]
    .map(normalizeMappingKey)
    .filter(Boolean);

  let mappedGroup = null;
  for (const key of rawKeys) {
    if (mapping[key]) {
      mappedGroup = mapping[key];
      break;
    }
  }

  const detected = detectCategory(first);
  if (!mappedGroup) {
    if (detected === "cards") {
      mappedGroup = mapping.trading_cards || mapping.pokemon || mapping.cards || "Cards";
    } else if (detected === "diecast") {
      mappedGroup = mapping.diecast || mapping.hot_wheels || mapping.diecast_cars || "Diecast";
    }
  }

  if (!mappedGroup) return null;
  const targetGroupLower = String(mappedGroup).toLowerCase();
  const matched =
    channels.find((c) => String(c.group || "").toLowerCase() === targetGroupLower) ||
    channels.find((c) => String(c.niche || "").toLowerCase() === detected) ||
    channels.find((c) => String(c.name || "").toLowerCase() === targetGroupLower) ||
    null;

  if (matched) return clone(matched);
  return {
    id: null,
    name: mappedGroup,
    niche: detected === "cards" || detected === "diecast" ? detected : targetGroupLower,
    group: mappedGroup,
    status: "not_connected",
  };
}

module.exports = {
  DEFAULT_CHANNELS,
  DEFAULT_CATEGORY_MAPPING,
  listChannels,
  getChannel,
  saveChannel,
  deleteChannel,
  updateChannelStatus,
  updateChannelConnection,
  getCategoryMapping,
  saveCategoryMapping,
  channelGroupForCategory,
  resolveChannelForItems,
};

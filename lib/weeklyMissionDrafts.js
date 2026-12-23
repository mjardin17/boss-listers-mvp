"use strict";
// lib/weeklyMissionDrafts.js
// Step 3 of JOB-WEEKLY-MISSION: when Joshua approves a weekly mission, each task
// creates DRAFTS ONLY — never posts, lists, or uploads anywhere.
//   - Listing tasks -> private listing drafts in the Buddy Lounge intake store
//     (same JSON file and IntakeItem shape as lib/intake/store.ts: stage "draft",
//     status "needs_ok").
//   - Video tasks -> private video drafts in /video-drafts via lib/videoDraft.js
//     createDraft() with a scheduled slot (scheduledFor, status "drafting").
// Never includes Base Set 2 Charizard 4/130 (lib/listingGuards.js). Idempotent per mission.

const path = require("node:path");
const crypto = require("node:crypto");
const fs = require("fs-extra");

const { isListable } = require("./listingGuards");
const { stockStage } = require("./stockList");
const { inferItemType } = require("./weeklyMission");
const { createDraft, listDrafts } = require("./videoDraft");
const { listChannels, getCategoryMapping } = require("./channelVideos");
const { buildWeekDays, resolveChannelForProduct } = require("./weeklyVideoCalendar");
const { postLoungeActivity } = require("./buddy/loungeActivity");

const MAX_LOUNGE_ITEMS = 500;
const MAX_LISTING_DRAFTS_PER_TASK = 15;
const MAX_VIDEO_DRAFTS_PER_TASK = 5;

function getIntakeFilePath() {
  if (process.env.INTAKE_FILE) return process.env.INTAKE_FILE;
  const dataDir = process.env.DATA_DIR || path.join(process.cwd(), "data");
  return path.join(dataDir, "intake-items.json");
}

function readIntakeItems() {
  try {
    const parsed = fs.readJsonSync(getIntakeFilePath());
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeIntakeItems(items) {
  const filePath = getIntakeFilePath();
  fs.ensureDirSync(path.dirname(filePath));
  fs.writeJsonSync(filePath, items.slice(-MAX_LOUNGE_ITEMS), { spaces: 2 });
}

function laneForItemType(itemType) {
  const lower = String(itemType || "").toLowerCase();
  if (lower.includes("diecast") || lower.includes("car")) return "diecast";
  if (lower.includes("card")) return "cards";
  if (lower.includes("figure")) return "figures";
  if (lower.includes("comic")) return "comics";
  if (lower.includes("apparel")) return "apparel";
  return "other";
}

function safeHttpsPhoto(url) {
  const clean = String(url || "").trim();
  return /^https:\/\/[^\s]+$/i.test(clean) && clean.length < 600 ? [clean] : [];
}

function toVideoDraftItem(product) {
  const price = Number(product?.price ?? product?.priceMedian);
  const category = product?.category || product?.lane || inferItemType(product);
  return {
    id: String(product.id || product.sku || crypto.randomUUID()),
    sku: product.sku || null,
    title: String(product.title || product.sku || "Untitled item").trim(),
    set: product.set || product.card_details?.set || null,
    cardNumber: product.cardNumber || product.card_details?.cardNumber || null,
    variant: product.variant || product.card_details?.variant || null,
    condition: product.condition || null,
    priceMedian: Number.isFinite(price) && price > 0 ? price : null,
    priceSource: Number.isFinite(price) && price > 0 ? "store listing" : "none",
    lane: category,
    category,
    imageUrl: product.image_url || product.imageUrl || null,
    storeUrl: product.storeUrl || product.store_url || product.listing_url || product.listingUrl || null,
    description: product.description || "",
  };
}

function pickChannelForTask(task, channels = [], categoryMapping = {}) {
  const list = Array.isArray(channels) ? channels : [];
  if (task.channel) {
    const exact = list.find(
      (c) =>
        String(c.name || "").toLowerCase() === String(task.channel).toLowerCase() ||
        String(c.group || "").toLowerCase() === String(task.channel).toLowerCase()
    );
    if (exact) return exact;
    return {
      id: `channel-${String(task.channel).toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
      name: task.channel,
      niche: laneForItemType(task.itemType),
      group: task.channel,
      status: "not_connected",
    };
  }
  return resolveChannelForProduct({ category: task.itemType, title: task.title }, list, categoryMapping);
}

function createLoungeDraftsForTask({ mission, task, tenantId, products = [], now = new Date() }) {
  const stamp = (now instanceof Date ? now : new Date(now)).toISOString();
  const desiredCount = Math.max(1, Math.min(MAX_LISTING_DRAFTS_PER_TASK, Number(task.targetCount) || 3));
  const lane = laneForItemType(task.itemType);

  const all = readIntakeItems();
  const existingForTask = all.filter(
    (item) =>
      item.tenantId === tenantId &&
      item.draft?.missionId === mission.id &&
      item.draft?.missionTaskId === task.id
  );
  if (existingForTask.length > 0) {
    return {
      created: [],
      existing: existingForTask.map((i) => ({
        id: i.id,
        title: i.draft?.title || "Untitled draft",
        status: i.status,
        stage: i.stage,
        sku: i.sku || null,
      })),
    };
  }

  // Prefer real unlisted/in-house stock matching the task's itemType (always respecting listingGuards)
  const safeUnlisted = (Array.isArray(products) ? products : [])
    .filter((p) => p && isListable(p))
    .filter((p) => {
      const stage = stockStage(p);
      return stage === "intake" || stage === "needs_review" || stage === "ready";
    });

  const matchingUnlisted = task.itemType
    ? safeUnlisted.filter((p) => inferItemType(p).toLowerCase() === String(task.itemType).toLowerCase())
    : safeUnlisted;
  const candidatePool = matchingUnlisted.length ? matchingUnlisted : safeUnlisted;

  const createdItems = [];
  for (let i = 0; i < desiredCount; i += 1) {
    const stock = candidatePool[i] || null;
    const priceNum = Number(stock?.price);
    const hasPrice = Number.isFinite(priceNum) && priceNum > 0;
    const title = stock?.title
      ? String(stock.title).trim()
      : `${task.itemType || "Inventory"} listing draft ${i + 1} (${mission.weekStart})`;

    const item = {
      id: crypto.randomUUID(),
      tenantId,
      photos: stock ? safeHttpsPhoto(stock.image_url || stock.imageUrl) : [],
      stage: "draft",
      status: "needs_ok",
      draft: {
        title,
        brand: stock?.brand || null,
        category: stock?.category || task.itemType || null,
        condition: stock?.condition || null,
        description: stock?.description || `Private draft created from Weekly Mission (${mission.id}): ${task.title}. Review and add real photos/comps before listing.`,
        lane,
        tags: ["weekly-mission", mission.weekStart, ...(task.site ? [task.site] : [])],
        missionId: mission.id,
        missionTaskId: task.id,
        targetSite: task.site || null,
      },
      price: hasPrice
        ? { suggested: priceNum, basis: "real-data", note: "From your existing in-house stock record. Verify before listing." }
        : { suggested: null, basis: "none", note: "No price guessed. Check real sold comps in the Lounge before listing." },
      sku: stock?.sku || null,
      log: [
        {
          at: stamp,
          boss: "Weekly Mission",
          text: `Created as a private Lounge draft from approved mission ${mission.id} (${task.title}). Nothing was posted.`,
        },
      ],
      error: null,
      createdAt: stamp,
      updatedAt: stamp,
    };

    // Double guard before writing
    if (!isListable(item.draft)) continue;
    all.push(item);
    createdItems.push(item);
  }

  writeIntakeItems(all);

  return {
    created: createdItems.map((i) => ({
      id: i.id,
      title: i.draft.title,
      status: i.status,
      stage: i.stage,
      sku: i.sku,
      taskId: task.id,
    })),
    existing: [],
  };
}

async function createVideoDraftsForTask({
  mission,
  task,
  tenantId,
  ownerUserId = null,
  products = [],
  channels = [],
  categoryMapping = {},
  fetchImpl = fetch,
}) {
  const existingQueue = await listDrafts(tenantId, 300);
  const taskTag = `weekly_mission:${mission.id}:${task.id}`;
  const already = existingQueue.filter((d) => d.calendarBucket === taskTag);
  if (already.length > 0) {
    return {
      created: [],
      existing: already.map((d) => ({
        id: d.id,
        title: d.title,
        channel: d.channel?.name || null,
        scheduledFor: d.scheduledFor || null,
        status: d.status,
        taskId: task.id,
      })),
    };
  }

  const channel = pickChannelForTask(task, channels, categoryMapping);
  const count = task.kind === "schedule_video_slot"
    ? 1
    : Math.max(1, Math.min(MAX_VIDEO_DRAFTS_PER_TASK, Number(task.targetCount) || 2));

  // Filter real active in-stock items (always excluding Base Set 2 Charizard 4/130)
  const safeActive = (Array.isArray(products) ? products : [])
    .filter((p) => p && isListable(p))
    .filter((p) => {
      const stage = stockStage(p);
      return stage !== "archived" && stage !== "sold" && Number(p.quantity ?? 1) > 0 && String(p.title || "").trim();
    });

  const typeMatched = task.itemType
    ? safeActive.filter((p) => inferItemType(p).toLowerCase() === String(task.itemType).toLowerCase())
    : safeActive;
  const stockPool = typeMatched.length ? typeMatched : safeActive;

  // Spread slots across the week for multi-video tasks, or use exact winning slot for schedule tasks
  const weekDays = buildWeekDays(mission.weekStart);
  const preferredOffsets = [1, 3, 4, 2, 5]; // Tue, Thu, Fri, Wed, Sat
  const baseHour = String(Math.max(0, Math.min(23, Number(task.schedule?.hour ?? 18)))).padStart(2, "0");

  const created = [];
  for (let i = 0; i < count; i += 1) {
    let scheduledFor;
    if (task.kind === "schedule_video_slot" && task.schedule?.scheduledIso) {
      scheduledFor = task.schedule.scheduledIso;
    } else if (task.kind === "schedule_video_slot" && task.schedule?.scheduledDate) {
      scheduledFor = `${task.schedule.scheduledDate}T${baseHour}:00:00`;
    } else {
      const dayObj = weekDays[preferredOffsets[i % preferredOffsets.length]] || weekDays[0];
      scheduledFor = `${dayObj.date}T${baseHour}:00:00`;
    }

    // Slice up to 3 real items per video draft without reusing the same item if enough stock exists
    const sliceStart = stockPool.length > 0 ? (i * 2) % stockPool.length : 0;
    const pickedProducts = [];
    for (let j = 0; j < Math.min(3, stockPool.length); j += 1) {
      pickedProducts.push(stockPool[(sliceStart + j) % stockPool.length]);
    }

    const items = pickedProducts.length
      ? pickedProducts.map(toVideoDraftItem)
      : [
          {
            id: `mission-slot-${mission.weekStart}-${i + 1}`,
            sku: null,
            title: `${task.title}${count > 1 ? ` #${i + 1}` : ""} (pick stock item)`,
            priceMedian: null,
            priceSource: "none",
            lane: laneForItemType(task.itemType),
            category: task.itemType || null,
            storeUrl: null,
            description: "Video draft slot created from Weekly Mission. Add real stock items before sending to Shelfline.",
          },
        ];

    const draft = await createDraft({
      items,
      channel,
      format: task.format === "walkthrough" ? "walkthrough" : "short",
      tenantId,
      ownerUserId,
      fetchImpl,
      scheduledFor,
      calendarBucket: taskTag,
      calendarWeekStart: mission.weekStart,
      calendarReason: `Weekly Mission (${mission.id}): ${task.title}`,
    });

    created.push({
      id: draft.id,
      title: draft.title,
      channel: draft.channel?.name || channel.name,
      scheduledFor: draft.scheduledFor,
      status: draft.status,
      taskId: task.id,
    });
  }

  return { created, existing: [] };
}

/**
 * Turns every task in an approved mission into drafts only:
 *   - list_stock -> Buddy Lounge private listing drafts (stage "draft", status "needs_ok")
 *   - make_videos / schedule_video_slot -> /video-drafts drafts with scheduledFor (status "drafting")
 * Never publishes, posts, lists, or uploads anything.
 */
async function createDraftsForMission({
  mission,
  tenantId,
  ownerUserId = null,
  products = [],
  channels,
  categoryMapping,
  fetchImpl = fetch,
  now = new Date(),
} = {}) {
  if (!mission || !tenantId) throw new Error("mission and tenantId are required.");

  const resolvedChannels = channels || (await listChannels().catch(() => []));
  const resolvedMapping = categoryMapping || (await getCategoryMapping().catch(() => ({})));

  const loungeDrafts = [];
  const videoDrafts = [];
  let reusedExisting = 0;

  for (const task of Array.isArray(mission.tasks) ? mission.tasks : []) {
    if (task.kind === "list_stock") {
      const res = createLoungeDraftsForTask({ mission, task, tenantId, products, now });
      loungeDrafts.push(...res.created, ...res.existing);
      reusedExisting += res.existing.length;
    } else if (task.kind === "make_videos" || task.kind === "schedule_video_slot") {
      const res = await createVideoDraftsForTask({
        mission,
        task,
        tenantId,
        ownerUserId,
        products,
        channels: resolvedChannels,
        categoryMapping: resolvedMapping,
        fetchImpl,
      });
      videoDrafts.push(...res.created, ...res.existing);
      reusedExisting += res.existing.length;
    }
  }

  await postLoungeActivity({
    source: "bosslisters",
    kind: "weekly_mission",
    title: `Weekly Mission approved (drafts only): ${mission.title}`,
    text: `Created ${loungeDrafts.length} Lounge listing draft(s) and ${videoDrafts.length} scheduled video draft(s). Nothing was posted or listed.`,
    outcome: "worked",
    link: "/mission",
  }).catch(() => {});

  return {
    draftOnly: true,
    publishedCount: 0,
    reusedExisting,
    loungeDrafts,
    videoDrafts,
  };
}

module.exports = {
  getIntakeFilePath,
  createLoungeDraftsForTask,
  createVideoDraftsForTask,
  createDraftsForMission,
};

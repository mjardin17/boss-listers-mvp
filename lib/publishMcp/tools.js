"use strict";
// lib/publishMcp/tools.js
// The five Publish MCP tools. Safety rules:
//   - publish_post and schedule_post only ever CREATE drafts/queue items.
//   - Only items carrying Joshua's approval flag (set via approveItem, i.e.
//     his own page/API) can be executed — and agents can never set it.
//   - Execution uses the existing publish paths: YouTube goes to Shelfline
//     (which holds the connection and its own approve step); the other sites
//     are handed to their poster flows, which still require PUBLISH_LIVE.
//   - Every call posts an activity event to the Buddy Lounge (never breaks
//     when the Lounge is offline).
// Real data only: missing settings or connections are reported plainly.

const store = require("./store");
const shelfline = require("../shelflineClient");
const { postLoungeActivity } = require("../buddy/loungeActivity");

const SITE_IDS = ["youtube", "instagram", "facebook", "tiktok", "pinterest", "outpost-card-vault"];

function clip(v, n) {
  return String(v == null ? "" : v).replace(/\s+/g, " ").trim().slice(0, n);
}

function sanitizeSites(sites) {
  const list = Array.isArray(sites) ? sites : [];
  const clean = [...new Set(list.map((s) => clip(s, 30)).filter(Boolean))];
  const unknown = clean.filter((s) => !SITE_IDS.includes(s));
  if (unknown.length) {
    const err = new Error(`Unknown destination sites: ${unknown.join(", ")}. Known: ${SITE_IDS.join(", ")}`);
    err.statusCode = 400;
    throw err;
  }
  if (!clean.length) {
    const err = new Error("sites must be a non-empty list");
    err.statusCode = 400;
    throw err;
  }
  return clean;
}

async function lounge(deps, title, text, outcome) {
  const impl = deps.loungeImpl || postLoungeActivity;
  try {
    return await impl(
      { source: "publish-mcp", kind: "tool_call", title, text, outcome },
      { env: deps.env || process.env, fetchImpl: deps.fetchImpl || fetch, timeoutMs: deps.loungeTimeoutMs || 2000 }
    );
  } catch {
    return { ok: false, skipped: true };
  }
}

/**
 * Execute an APPROVED item through the real paths.
 * - youtube: hand-off to Shelfline postDraft (Shelfline publishes after its own review).
 * - others: recorded as ready-for-the-poster-flow; those flows still need
 *   PUBLISH_LIVE confirm with saved tokens, so nothing extra goes live here.
 */
async function executeApprovedItem(item, deps = {}) {
  const env = deps.env || process.env;
  const fetchImpl = deps.fetchImpl || fetch;
  const results = [];
  let anyPublished = false;

  for (const site of item.sites) {
    if (site === "youtube") {
      await shelfline.loadStoredSettingsIntoEnv(env);
      if (!shelfline.isConfigured(env)) {
        results.push({ site, ok: false, reason: "Shelfline not configured (SHELFLINE_URL / SHELFLINE_KEY). Nothing sent." });
        continue;
      }
      const res = await shelfline.postDraft(
        {
          title: item.title,
          description: item.caption || "",
          videoFilePath: item.videoUrl || undefined,
          channelId: (item.meta && item.meta.channelId) || undefined,
          items: [],
          source: "bosslisters-publish-mcp",
        },
        fetchImpl,
        env
      );
      if (res.ok) {
        anyPublished = true;
        results.push({ site, ok: true, detail: `Draft handed to Shelfline (draftId ${res.draftId || "n/a"}). Shelfline publishes it after its own review.` });
      } else {
        results.push({ site, ok: false, reason: res.reason || res.error || "Shelfline hand-off failed." });
      }
      continue;
    }
    if (site === "outpost-card-vault") {
      results.push({ site, ok: false, reason: "Outpost Card Vault does not exist yet." });
      continue;
    }
    results.push({
      site,
      ok: false,
      queued: true,
      reason: `Ready for the ${site} poster flow. That flow still needs saved tokens and Joshua's PUBLISH_LIVE confirm — this tool never bypasses it.`,
    });
  }

  const status = anyPublished ? "published" : results.every((r) => r.ok === false && !r.queued) ? "failed" : "approved";
  const saved = await (deps.storeImpl || store).recordResults(item.id, results, { status });
  return { item: saved, results, anyPublished };
}

/**
 * publish_post: creates a queue item (draft). If args.itemId names an item
 * that ALREADY carries Joshua's approval flag, that item is executed.
 * A freshly created item is never approved, so agent calls never publish.
 */
async function publishPost(args = {}, deps = {}) {
  const storeImpl = deps.storeImpl || store;
  const env = deps.env || process.env;
  try {
    let outcome = "worked";
    let result;
    if (args.itemId) {
      const item = await storeImpl.getItem(String(args.itemId));
      if (!item) {
        result = { ok: false, error: `No queue item ${clip(args.itemId, 40)}.` };
        outcome = "failed";
      } else if (item.approved !== true) {
        result = {
          ok: true,
          itemId: item.id,
          status: item.status,
          published: false,
          note: "Joshua has not approved this item, so nothing was sent. He approves it on his Creator page; then publish_post with this itemId will run it.",
        };
      } else {
        const exec = await executeApprovedItem(item, { ...deps, env, storeImpl });
        result = {
          ok: true,
          itemId: item.id,
          status: exec.item.status,
          published: exec.anyPublished,
          results: exec.results,
          note: exec.anyPublished
            ? "Ran with Joshua's approval flag on the item."
            : "Approval flag present; nothing could be sent yet (see per-site reasons).",
        };
      }
    } else {
      const sites = sanitizeSites(args.sites);
      if (!clip(args.title, 1)) {
        result = { ok: false, error: "title is required" };
        outcome = "failed";
      } else {
        const item = await storeImpl.insertItem({
          tool: "publish_post",
          kind: "post",
          title: args.title,
          sites,
          caption: args.caption || null,
          videoUrl: args.videoUrl || null,
          draftId: args.draftId || null,
          meta: args.channelId ? { channelId: clip(args.channelId, 80) } : {},
        });
        result = {
          ok: true,
          itemId: item.id,
          status: item.status,
          published: false,
          note: "Saved as a DRAFT in the publish queue. It publishes only after Joshua approves that item on his Creator page — agents can never approve.",
        };
      }
    }
    await lounge(deps, "publish_mcp publish_post", `${clip(result.note || result.error || "", 300)}`, outcome);
    return result;
  } catch (err) {
    await lounge(deps, "publish_mcp publish_post", clip(err.message, 300), "failed");
    return { ok: false, error: err.message };
  }
}

/** schedule_post: creates a scheduled queue item (still needs Joshua's flag). */
async function schedulePost(args = {}, deps = {}) {
  const storeImpl = deps.storeImpl || store;
  try {
    const sites = sanitizeSites(args.sites);
    let result;
    let outcome = "worked";
    const when = args.scheduledFor ? new Date(args.scheduledFor) : null;
    if (!when || Number.isNaN(when.getTime())) {
      result = { ok: false, error: "scheduledFor must be an ISO date/time" };
      outcome = "failed";
    } else if (!clip(args.title, 1)) {
      result = { ok: false, error: "title is required" };
      outcome = "failed";
    } else {
      const item = await storeImpl.insertItem({
        tool: "schedule_post",
        kind: "schedule",
        title: args.title,
        sites,
        caption: args.caption || null,
        videoUrl: args.videoUrl || null,
        draftId: args.draftId || null,
        scheduledFor: when.toISOString(),
        meta: args.channelId ? { channelId: clip(args.channelId, 80) } : {},
      });
      result = {
        ok: true,
        itemId: item.id,
        status: item.status,
        scheduledFor: item.scheduledFor,
        note: "Queued as SCHEDULED and unapproved. It runs at the scheduled time only if Joshua approved that item — agents can never approve.",
      };
    }
    await lounge(deps, "publish_mcp schedule_post", clip(result.note || result.error || "", 300), outcome);
    return result;
  } catch (err) {
    await lounge(deps, "publish_mcp schedule_post", clip(err.message, 300), "failed");
    return { ok: false, error: err.message };
  }
}

/** list_scheduled: the queue, plainly. */
async function listScheduled(args = {}, deps = {}) {
  const storeImpl = deps.storeImpl || store;
  const statusFilter = args.status && store.STATUSES.includes(args.status) ? args.status : undefined;
  const items = await storeImpl.listItems({ status: statusFilter, limit: args.limit || 50 });
  const result = {
    ok: true,
    count: items.length,
    items: items.map((i) => ({
      id: i.id,
      title: i.title,
      kind: i.kind,
      sites: i.sites,
      status: i.status,
      approved: i.approved,
      scheduledFor: i.scheduledFor,
      createdAt: i.createdAt,
    })),
    note: "Items run only when Joshua's approval flag is set on them.",
  };
  await lounge(deps, "publish_mcp list_scheduled", `${items.length} item(s) listed.`, "worked");
  return result;
}

/** post_analytics: reads the local creator analytics list (step 4 store). */
async function postAnalytics(args = {}, deps = {}) {
  let rows = null;
  try {
    const analytics = require("../creatorAnalytics");
    rows = await analytics.listAnalytics({ draftId: args.draftId || null, env: deps.env || process.env });
  } catch {
    rows = null;
  }
  const result = rows
    ? { ok: true, analytics: rows, note: "Real numbers only; blanks mean the site has not been read yet." }
    : { ok: false, error: "No analytics collected yet. Open the Creator page and run a read-back first." };
  await lounge(deps, "publish_mcp post_analytics", rows ? `${Array.isArray(rows) ? rows.length : 0} row(s).` : "No analytics collected yet.", rows ? "worked" : "failed");
  return result;
}

/** recent_comments: reads the keyword funnel comment log (step 3 store). */
async function recentComments(args = {}, deps = {}) {
  let data = null;
  try {
    const funnel = require("../keywordFunnel/log");
    data = await funnel.readLog({ limit: args.limit || 30, env: deps.env || process.env });
  } catch {
    data = null;
  }
  const hasContent = Boolean(data && ((data.comments && data.comments.length) || (data.replies && data.replies.length) || Object.keys((data && data.enabledPosts) || {}).length));
  const result = hasContent
    ? { ok: true, comments: data.comments, repliesSent: data.replies, note: "Real comments from Joshua's own posts only." }
    : { ok: false, error: "No comments collected yet. The keyword funnel has not scanned any posts." };
  await lounge(deps, "publish_mcp recent_comments", data ? `${(data.comments || []).length} comment(s).` : "No comments collected yet.", data ? "worked" : "failed");
  return result;
}

const TOOLS = [
  {
    name: "publish_post",
    description:
      "Create a publish queue DRAFT (title, sites, caption). Nothing is sent: the item publishes only after Joshua approves that exact item on his Creator page. To run an already-approved item, pass its itemId.",
    inputSchema: {
      type: "object",
      properties: {
        itemId: { type: "string", description: "Run this already-approved queue item instead of creating a new one" },
        title: { type: "string" },
        sites: { type: "array", items: { type: "string", enum: SITE_IDS } },
        caption: { type: "string" },
        videoUrl: { type: "string" },
        draftId: { type: "string", description: "Existing BossListers video draft id to attach" },
        channelId: { type: "string", description: "Destination channel id from the routing config" },
      },
    },
  },
  {
    name: "schedule_post",
    description:
      "Queue a post for a future time. Creates an unapproved scheduled item; it runs at that time only if Joshua approved the item. Agents can never approve.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string" },
        sites: { type: "array", items: { type: "string", enum: SITE_IDS } },
        scheduledFor: { type: "string", description: "ISO date/time" },
        caption: { type: "string" },
        videoUrl: { type: "string" },
        draftId: { type: "string" },
        channelId: { type: "string" },
      },
      required: ["title", "sites", "scheduledFor"],
    },
  },
  {
    name: "list_scheduled",
    description: "List the publish queue: drafts, scheduled and approved items, with their approval state.",
    inputSchema: { type: "object", properties: { status: { type: "string", enum: store.STATUSES }, limit: { type: "number" } } },
  },
  {
    name: "post_analytics",
    description: "Read the local analytics list (views, likes, comments, watch time, links) across sites. Honest blanks where a site has not been read.",
    inputSchema: { type: "object", properties: { draftId: { type: "string" } } },
  },
  {
    name: "recent_comments",
    description: "Read recent real comments on Joshua's own posts (from the keyword funnel log) and the replies that were sent.",
    inputSchema: { type: "object", properties: { limit: { type: "number" } } },
  },
];

function toolResult(result) {
  return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
}

/** Run a tool by name (used by the stdio server and the tests). */
async function runTool(name, args = {}, deps = {}) {
  switch (name) {
    case "publish_post":
      return publishPost(args, deps);
    case "schedule_post":
      return schedulePost(args, deps);
    case "list_scheduled":
      return listScheduled(args, deps);
    case "post_analytics":
      return postAnalytics(args, deps);
    case "recent_comments":
      return recentComments(args, deps);
    default:
      return { ok: false, error: `Unknown tool ${clip(name, 40)}` };
  }
}

module.exports = { SITE_IDS, TOOLS, runTool, toolResult, executeApprovedItem, sanitizeSites };

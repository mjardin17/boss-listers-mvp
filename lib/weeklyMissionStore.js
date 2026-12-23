"use strict";
// lib/weeklyMissionStore.js
// Persists weekly mission approvals/declines locally (DATA_DIR/weekly-missions.json)
// and sends approved missions as orders to the Empire Command Center mission board
// (POST /api/mission/orders with Bearer EMPIRE_OPERATOR_TOKEN).
// If the mission board is offline or unconfigured, the mission stays stored locally
// as approved with boardSync.status = "pending_retry" so it can be retried later.
// Never logs or returns EMPIRE_OPERATOR_TOKEN. Never posts/lists to marketplaces.

const path = require("node:path");
const fs = require("fs-extra");
const { isListable } = require("./listingGuards");

const DEFAULT_MISSION_BOARD_URL = "http://127.0.0.1:3000";
const MAX_STORED_MISSIONS = 104;

function getStorePath() {
  const dataDir = process.env.DATA_DIR || path.join(process.cwd(), "data");
  return path.join(dataDir, "weekly-missions.json");
}

function resolveMissionBoardUrl(env = process.env) {
  const raw = String(
    env.EMPIRE_COMMAND_CENTER_URL ||
    env.MISSION_BOARD_URL ||
    env.EMPIRE_MISSION_BOARD_URL ||
    DEFAULT_MISSION_BOARD_URL
  ).trim();
  return raw.replace(/\/+$/, "");
}

function readAllRecords() {
  try {
    const data = fs.readJsonSync(getStorePath());
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

function writeAllRecords(records) {
  const filePath = getStorePath();
  fs.ensureDirSync(path.dirname(filePath));
  fs.writeJsonSync(filePath, records.slice(-MAX_STORED_MISSIONS), { spaces: 2 });
}

function getMissionRecord(tenantId, weekStart) {
  if (!tenantId || !weekStart) return null;
  const all = readAllRecords();
  return all.find((r) => r.tenantId === tenantId && r.weekStart === weekStart) || null;
}

function listMissionRecords(tenantId) {
  if (!tenantId) return [];
  return readAllRecords()
    .filter((r) => r.tenantId === tenantId)
    .sort((a, b) => String(b.weekStart || "").localeCompare(String(a.weekStart || "")));
}

function saveMissionRecord(record) {
  const all = readAllRecords();
  const idx = all.findIndex((r) => r.tenantId === record.tenantId && r.weekStart === record.weekStart);
  const next = { ...record, updatedAt: new Date().toISOString() };
  if (idx >= 0) all[idx] = next;
  else all.push(next);
  writeAllRecords(all);
  return next;
}

function buildMissionBoardOrderPayload(mission, approvedAt) {
  return {
    source: "bosslisters",
    missionId: mission.id,
    weekStart: mission.weekStart,
    title: mission.title,
    summary: mission.summary,
    draftOnly: true,
    fallbackUsed: Boolean(mission.fallbackUsed),
    approvedAt,
    tasks: (Array.isArray(mission.tasks) ? mission.tasks : []).map((t) => ({
      id: t.id,
      kind: t.kind,
      title: t.title,
      targetCount: t.targetCount,
      itemType: t.itemType || null,
      site: t.site || null,
      channel: t.channel || null,
      format: t.format || null,
      schedule: t.schedule || null,
      justification: t.justification,
      realNumber: t.realNumber || null,
      sampleSize: Number(t.sampleSize || 0),
      enoughData: Boolean(t.enoughData),
    })),
  };
}

/**
 * Sends an approved mission to POST /api/mission/orders with Bearer EMPIRE_OPERATOR_TOKEN.
 * Never throws; returns { ok, synced, offline, orderId, status, note }.
 */
async function postMissionToBoard({
  mission,
  approvedAt = new Date().toISOString(),
  env = process.env,
  fetchImpl = fetch,
  timeoutMs = 4000,
} = {}) {
  const token = String(env.EMPIRE_OPERATOR_TOKEN || "").trim();
  const baseUrl = resolveMissionBoardUrl(env);
  if (!token) {
    return {
      ok: false,
      synced: false,
      offline: true,
      orderId: null,
      status: 0,
      note: "Mission board token is not set — stored locally as approved and will retry later.",
    };
  }
  const payload = buildMissionBoardOrderPayload(mission, approvedAt);
  try {
    const res = await fetchImpl(`${baseUrl}/api/mission/orders`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      return {
        ok: false,
        synced: false,
        offline: true,
        orderId: null,
        status: res.status,
        note: `Mission board returned HTTP ${res.status} — stored locally as approved and will retry later.`,
      };
    }
    return {
      ok: true,
      synced: true,
      offline: false,
      orderId: body?.id || body?.orderId || body?.order?.id || null,
      status: res.status,
      note: "Sent to the mission board.",
    };
  } catch {
    return {
      ok: false,
      synced: false,
      offline: true,
      orderId: null,
      status: 0,
      note: "Mission board is not running right now — stored locally as approved and will retry later.",
    };
  }
}

async function approveMission({
  tenantId,
  mission,
  env = process.env,
  fetchImpl = fetch,
  now = new Date(),
  timeoutMs = 4000,
  onApprovedDrafts = null,
} = {}) {
  if (!tenantId) throw new Error("tenantId is required.");
  if (!mission || !mission.weekStart) throw new Error("mission is required.");

  // Safety check: refuse if a blocked item ever slipped into mission tasks
  for (const task of mission.tasks || []) {
    if (!isListable(task)) {
      const err = new Error("Mission contains a blocked item and cannot be approved.");
      err.statusCode = 403;
      throw err;
    }
  }

  const nowIso = (now instanceof Date ? now : new Date(now)).toISOString();
  const existing = getMissionRecord(tenantId, mission.weekStart);
  const approvedAt = existing?.approvedAt || nowIso;

  let boardSync = existing?.boardSync || null;
  if (!boardSync?.synced) {
    const boardRes = await postMissionToBoard({ mission, approvedAt, env, fetchImpl, timeoutMs });
    boardSync = {
      status: boardRes.synced ? "synced" : "pending_retry",
      synced: boardRes.synced,
      orderId: boardRes.orderId,
      syncedAt: boardRes.synced ? nowIso : null,
      lastAttemptAt: nowIso,
      attempts: Number(boardSync?.attempts || 0) + 1,
      note: boardRes.note,
    };
  }

  let drafts = existing?.drafts || null;
  if (typeof onApprovedDrafts === "function") {
    drafts = await onApprovedDrafts({ mission, existing });
  }

  const record = saveMissionRecord({
    tenantId,
    missionId: mission.id,
    weekStart: mission.weekStart,
    status: "approved",
    approvedAt,
    declinedAt: null,
    mission,
    boardSync,
    drafts,
  });

  const message = boardSync.synced
    ? "Mission approved and sent to the mission board. Drafts only — nothing was posted."
    : `Mission approved and saved locally. ${boardSync.note} Drafts only — nothing was posted.`;

  return { ok: true, record, boardSynced: boardSync.synced, message };
}

function declineMission({ tenantId, mission, now = new Date() } = {}) {
  if (!tenantId) throw new Error("tenantId is required.");
  if (!mission || !mission.weekStart) throw new Error("mission is required.");
  const nowIso = (now instanceof Date ? now : new Date(now)).toISOString();
  const record = saveMissionRecord({
    tenantId,
    missionId: mission.id,
    weekStart: mission.weekStart,
    status: "declined",
    approvedAt: null,
    declinedAt: nowIso,
    mission,
    boardSync: null,
    drafts: null,
  });
  return {
    ok: true,
    record,
    message: "Mission declined. Nothing was sent to the mission board and no drafts were created.",
  };
}

/**
 * Retries sending any locally approved mission that has boardSync.status === "pending_retry".
 */
async function retryPendingMissionSyncs({
  tenantId,
  env = process.env,
  fetchImpl = fetch,
  now = new Date(),
  timeoutMs = 1500,
} = {}) {
  const records = listMissionRecords(tenantId).filter(
    (r) => r.status === "approved" && r.boardSync && r.boardSync.status === "pending_retry"
  );
  const updated = [];
  const nowIso = (now instanceof Date ? now : new Date(now)).toISOString();
  for (const rec of records) {
    const boardRes = await postMissionToBoard({
      mission: rec.mission,
      approvedAt: rec.approvedAt || nowIso,
      env,
      fetchImpl,
      timeoutMs,
    });
    const next = saveMissionRecord({
      ...rec,
      boardSync: {
        status: boardRes.synced ? "synced" : "pending_retry",
        synced: boardRes.synced,
        orderId: boardRes.orderId || rec.boardSync.orderId || null,
        syncedAt: boardRes.synced ? nowIso : null,
        lastAttemptAt: nowIso,
        attempts: Number(rec.boardSync.attempts || 0) + 1,
        note: boardRes.note,
      },
    });
    updated.push(next);
  }
  return updated;
}

module.exports = {
  DEFAULT_MISSION_BOARD_URL,
  resolveMissionBoardUrl,
  getMissionRecord,
  listMissionRecords,
  saveMissionRecord,
  buildMissionBoardOrderPayload,
  postMissionToBoard,
  approveMission,
  declineMission,
  retryPendingMissionSyncs,
};

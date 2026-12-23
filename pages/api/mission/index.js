// GET /api/mission — current proposed weekly mission + stored decision state for the signed-in tenant
// POST /api/mission — { action: "approve" | "decline" }
// Approve sends the mission as an order to the mission board (POST /api/mission/orders,
// Bearer EMPIRE_OPERATOR_TOKEN), or stores it locally as approved to retry later if the
// board is offline. Nothing lists, posts, or uploads automatically.

const { requireSession } = require("../../../lib/requireSession");
const { enforceTenantRateLimit } = require("../../../lib/rateLimit");
const { generateWeeklyMissionForTenant } = require("../../../lib/weeklyMission");
const {
  getMissionRecord,
  approveMission,
  declineMission,
  retryPendingMissionSyncs,
} = require("../../../lib/weeklyMissionStore");
const { createDraftsForMission } = require("../../../lib/weeklyMissionDrafts");

export default async function handler(req, res) {
  if (req.method !== "GET" && req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  const session = await requireSession(req, res);
  if (!session) return undefined;
  if (!enforceTenantRateLimit(session, res, "weekly-mission", { max: 60 })) return undefined;

  res.setHeader("Cache-Control", "private, no-store, max-age=0");
  const tenantId = session.tenantId;

  try {
    const { mission, inputs } = await generateWeeklyMissionForTenant({ tenantId });

    if (req.method === "GET") {
      let record = getMissionRecord(tenantId, mission.weekStart);
      if (record?.status === "approved" && record?.boardSync?.status === "pending_retry") {
        await retryPendingMissionSyncs({ tenantId, timeoutMs: 1500 });
        record = getMissionRecord(tenantId, mission.weekStart);
      }
      return res.status(200).json({
        ok: true,
        mission,
        record: record || {
          tenantId,
          missionId: mission.id,
          weekStart: mission.weekStart,
          status: "pending",
          approvedAt: null,
          declinedAt: null,
          boardSync: null,
          drafts: null,
        },
      });
    }

    const action = String(req.body?.action || "").trim().toLowerCase();
    if (action !== "approve" && action !== "decline") {
      return res.status(400).json({ ok: false, error: "Action must be 'approve' or 'decline'." });
    }

    if (action === "decline") {
      const result = declineMission({ tenantId, mission });
      return res.status(200).json({
        ok: true,
        mission,
        record: result.record,
        message: result.message,
      });
    }

    const result = await approveMission({
      tenantId,
      mission,
      onApprovedDrafts: async ({ mission: approvedMission }) =>
        createDraftsForMission({
          mission: approvedMission,
          tenantId,
          ownerUserId: session.userId,
          products: inputs.products,
          channels: inputs.channels,
        }),
    });
    return res.status(200).json({
      ok: true,
      mission,
      record: result.record,
      boardSynced: result.boardSynced,
      drafts: result.record?.drafts || null,
      message: result.message,
    });
  } catch (err) {
    console.error("[api/mission]", err.message);
    return res.status(err.statusCode && err.statusCode < 500 ? err.statusCode : 500).json({
      ok: false,
      error: "Could not process weekly mission right now.",
    });
  }
}

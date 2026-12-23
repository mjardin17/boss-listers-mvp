// GET /api/empire/mission (and /empire/mission via rewrite):
// Returns the current proposed weekly mission for the platform owner.
// Same auth as the other empire routes (X-Empire-Key). Read-only, no buyer PII.

const { loadEnvConfig } = require("@next/env");
const { requireEmpireKey } = require("../../../lib/requireEmpireKey");
const { ownerTenantId } = require("../../../lib/empireContract");
const { generateWeeklyMissionForTenant } = require("../../../lib/weeklyMission");
const { getMissionRecord } = require("../../../lib/weeklyMissionStore");

export default async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  if (!requireEmpireKey(req, res)) return;
  loadEnvConfig(process.cwd());
  const tenantId = ownerTenantId();
  if (!tenantId) {
    return res.status(503).json({ ok: false, error: "PLATFORM_OWNER_TENANT_ID is not set" });
  }

  try {
    const { mission } = await generateWeeklyMissionForTenant({ tenantId });
    const record = getMissionRecord(tenantId, mission.weekStart);
    res.setHeader("Cache-Control", "no-store");
    return res.status(200).json({
      ok: true,
      mission,
      approval: record
        ? {
            status: record.status,
            approvedAt: record.approvedAt || null,
            declinedAt: record.declinedAt || null,
            boardSync: record.boardSync || null,
            drafts: record.drafts || null,
          }
        : { status: "pending", approvedAt: null, declinedAt: null, boardSync: null, drafts: null },
      pendingSync: Boolean(record?.status === "approved" && record?.boardSync?.status === "pending_retry"),
    });
  } catch (err) {
    console.error("[empire/mission]", err.message);
    return res.status(502).json({ ok: false, error: "Weekly mission could not be loaded right now" });
  }
}

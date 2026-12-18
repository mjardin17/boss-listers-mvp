// POST /api/item-timeline/retry { followerId, stepKey, confirm: "PUBLISH_LIVE" }
// Every retry is explicit owner approval; the runner checks before posting.
const { requireSession } = require("../../../lib/requireSession");
const { enforceTenantRateLimit } = require("../../../lib/rateLimit");
const { retryFollowerStep } = require("../../../lib/itemFollower");
const { createFollowerDeps } = require("../../../lib/itemFollowerRunner");

export default async function handler(req, res) {
  if (req.method !== "POST") { res.setHeader("Allow", "POST"); return res.status(405).json({ ok: false, error: "Method not allowed" }); }
  const session = await requireSession(req, res);
  if (!session) return;
  if (!enforceTenantRateLimit(session, res, "item-follower-retry", { max: 10 })) return;
  const { followerId, stepKey, confirm } = req.body || {};
  if (typeof followerId !== "string" || typeof stepKey !== "string") return res.status(400).json({ ok: false, error: "followerId and stepKey are required." });
  try {
    if (session.role !== "owner") return res.status(403).json({ ok: false, error: "Only the workspace owner can approve a follower retry." });
    const item = await retryFollowerStep({ followerId, stepKey, confirm, requestUserId: session.userId }, createFollowerDeps({ tenantId: session.tenantId }));
    return res.status(200).json({ ok: true, item });
  } catch (error) {
    return res.status(error.statusCode || 500).json({ ok: false, error: error.message || "Approved retry failed." });
  }
}

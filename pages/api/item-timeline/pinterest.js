// POST /api/item-timeline/pinterest — choose a board and authorize the saved follower's Pinterest step.
const { requireSession } = require("../../../lib/requireSession");
const { enforceTenantRateLimit } = require("../../../lib/rateLimit");
const { assertListable } = require("../../../lib/listingGuards");
const { getItemFollower, saveItemFollower } = require("../../../lib/supabaseInventory");
const { runItemFollower } = require("../../../lib/itemFollower");
const { createFollowerDeps } = require("../../../lib/itemFollowerRunner");
const pinterest = require("../../../lib/pinterestTenant");

export default async function handler(req, res) {
  if (req.method !== "POST") { res.setHeader("Allow", "POST"); return res.status(405).json({ ok: false, error: "Method not allowed" }); }
  const session = await requireSession(req, res);
  if (!session) return;
  if (!enforceTenantRateLimit(session, res, "item-pinterest-pin", { max: 5 })) return;
  const { followerId, boardId, confirm } = req.body || {};
  if (typeof followerId !== "string" || typeof boardId !== "string" || !/^\d+$/.test(boardId)) return res.status(400).json({ ok: false, error: "A followerId and Pinterest boardId are required." });
  if (confirm !== "PUBLISH_LIVE") return res.status(400).json({ ok: false, error: "Owner approval is required before creating the Pinterest Pin." });
  if (session.role !== "owner") return res.status(403).json({ ok: false, error: "Only the workspace owner can approve this Pin." });
  try {
    const follower = await getItemFollower(session.tenantId, followerId);
    if (!follower) return res.status(404).json({ ok: false, error: "Item follower not found." });
    if (!follower.approved_at || String(follower.approved_by) !== String(session.userId)) return res.status(403).json({ ok: false, error: "Only the owner who approved this item can authorize its Pin." });
    if (follower.state === "stopped") return res.status(409).json({ ok: false, error: "This item is stopped or sold; no Pin was attempted." });
    const product = follower.products || {};
    assertListable({ ...product, sku: follower.sku });
    if (!product.image_url) return res.status(409).json({ ok: false, error: "This item has no saved real photo; a Pin cannot be created with placeholder imagery." });

    const credentials = await pinterest.refreshPinterestCredentialsIfNeeded(session.tenantId);
    if (!credentials?.accessToken) return res.status(409).json({ ok: false, error: "Connect Pinterest before creating a Pin." });
    const environment = pinterest.pinterestEnvironment();
    const boardResponse = await fetch(`${environment.apiBase}/boards/${encodeURIComponent(boardId)}`, {
      headers: { Authorization: `Bearer ${credentials.accessToken}` },
      signal: AbortSignal.timeout(12_000),
    });
    const board = await boardResponse.json().catch(() => ({}));
    if (!boardResponse.ok || String(board.id || "") !== boardId) return res.status(400).json({ ok: false, error: board.message || "That board is not available to this Pinterest account." });

    const steps = Array.isArray(follower.steps) ? follower.steps.map((step) => ({ ...step })) : [];
    let target = steps.find((step) => step.key === "social:pinterest");
    if (!target) {
      target = { key: "social:pinterest", label: "Pinterest Pin", group: "social", status: "waiting", attempts: 0, detail: "Owner approved the Pinterest Pin.", url: null };
      steps.push(target);
    }
    if (target.status === "done" || target.status === "posting") return res.status(409).json({ ok: false, error: target.status === "done" ? "This item already has a verified Pinterest Pin." : "A Pinterest Pin is already being created." });
    target.boardId = boardId;
    target.status = "posting";
    target.attempts = 0;
    target.detail = "Owner approved this Pin for the selected board; publishing and verifying it now.";
    target.updatedAt = new Date().toISOString();
    await saveItemFollower(session.tenantId, followerId, { steps, state: "active", alert_sent_at: null, stop_reason: null });
    const item = await runItemFollower(followerId, createFollowerDeps({ tenantId: session.tenantId }), { onlyStep: "social:pinterest", retryApproval: confirm });
    const pinStep = item?.steps?.find((step) => step.key === "social:pinterest");
    return res.status(pinStep?.status === "done" ? 200 : 502).json({ ok: pinStep?.status === "done", item, error: pinStep?.status === "failed" ? pinStep.detail : undefined });
  } catch (error) {
    console.error("[api/item-timeline/pinterest]", error.message);
    return res.status(error.statusCode || 502).json({ ok: false, error: error.message || "Pinterest Pin could not be created." });
  }
}

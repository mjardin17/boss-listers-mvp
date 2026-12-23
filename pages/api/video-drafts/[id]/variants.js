// GET  /api/video-drafts/[id]/variants — read saved per-site variants + live connection status
// POST /api/video-drafts/[id]/variants — generate per-site draft variants from an approved video draft,
//                                        or approve one site variant (still draft-only; never auto-posts).

const { requireSession } = require("../../../../lib/requireSession");
const { enforceTenantRateLimit } = require("../../../../lib/rateLimit");
const { getDraft, updateDraftStatus } = require("../../../../lib/videoDraft");
const {
  isDraftApprovedForVariants,
  buildSiteVariants,
  approveSiteVariant,
  resolveSiteConnections,
  hydrateVariantConnections,
  previewSiteVariantPost,
  SIGNIN_HUB_URL,
} = require("../../../../lib/videoSiteVariants");

export const config = { api: { bodyParser: { sizeLimit: "1mb" } }, maxDuration: 30 };

export default async function handler(req, res) {
  if (req.method !== "GET" && req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireSession(req, res);
  if (!session) return undefined;
  if (!enforceTenantRateLimit(session, res, "video-draft-variants", { max: 30 })) return undefined;

  res.setHeader("Cache-Control", "private, no-store, max-age=0");
  const draftId = String(req.query?.id || "").trim();

  try {
    const draft = await getDraft(draftId);
    if (!draft) return res.status(404).json({ ok: false, error: "Draft not found." });
    if (draft.tenantId !== session.tenantId) {
      return res.status(403).json({ ok: false, error: "Not your draft." });
    }

    const ownerTenant = String(process.env.PLATFORM_OWNER_TENANT_ID || "").trim().toLowerCase();
    const isOwner = Boolean(ownerTenant && String(session.tenantId || "").toLowerCase() === ownerTenant);
    const connectionStates = await resolveSiteConnections({
      userId: session.userId,
      isOwner,
      draft,
      env: process.env,
    });

    if (req.method === "GET") {
      const saved = Array.isArray(draft.siteVariants) ? draft.siteVariants : [];
      const variants = hydrateVariantConnections(saved, connectionStates, SIGNIN_HUB_URL);
      return res.status(200).json({ ok: true, variants, connectionStates, signinHubUrl: SIGNIN_HUB_URL });
    }

    const body = req.body || {};
    const action = String(body.action || "generate").trim();

    if (action === "generate") {
      if (!isDraftApprovedForVariants(draft)) {
        return res.status(400).json({
          ok: false,
          error: "Approve this video draft first before making per-site variants.",
        });
      }
      const variants = buildSiteVariants(draft, { connectionStates, signinHubUrl: SIGNIN_HUB_URL });
      const updated = await updateDraftStatus(draft.id, { siteVariants: variants });
      return res.status(200).json({
        ok: true,
        variants,
        draft: updated,
        message: "Created YouTube Short, TikTok, and Instagram Reel draft variants. Nothing posts until you approve.",
      });
    }

    if (action === "approve_variant") {
      const site = String(body.site || "").trim().toLowerCase();
      const existing = Array.isArray(draft.siteVariants) ? draft.siteVariants : [];
      if (!existing.length) {
        return res.status(400).json({ ok: false, error: "Generate site variants first." });
      }
      const { variants, approvedVariant } = approveSiteVariant(existing, site);
      if (!approvedVariant) {
        return res.status(404).json({ ok: false, error: `Variant for ${site} not found.` });
      }
      const hydrated = hydrateVariantConnections(variants, connectionStates, SIGNIN_HUB_URL);
      const updated = await updateDraftStatus(draft.id, { siteVariants: hydrated });
      return res.status(200).json({
        ok: true,
        variant: hydrated.find((v) => v.site === site),
        variants: hydrated,
        draft: updated,
        message: `${approvedVariant.siteLabel} variant approved. Nothing was posted automatically.`,
      });
    }

    if (action === "preview_post") {
      const site = String(body.site || "").trim().toLowerCase();
      const existing = Array.isArray(draft.siteVariants) ? draft.siteVariants : [];
      const variant = existing.find((v) => v.site === site);
      if (!variant) return res.status(404).json({ ok: false, error: "Variant not found." });
      const preview = await previewSiteVariantPost(variant, draft, { env: process.env });
      return res.status(200).json({ ok: true, preview });
    }

    return res.status(400).json({ ok: false, error: "Unknown action." });
  } catch (err) {
    console.error("[video-drafts/:id/variants]", err.message);
    return res.status(500).json({ ok: false, error: "Site variant operation failed." });
  }
}

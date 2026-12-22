const { requireSession } = require("../../../../lib/requireSession");
const { buildCardItem, buildLotItem } = require("../../../../lib/ebayCardDraft");

export default async function handler(req, res) {
  const session = await requireSession(req, res);
  if (!session) return;
  if (!session.tenantId) return res.status(403).json({ ok: false, error: "A tenant account is required." });
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  // The signed-in session is the only identity source. This route is preview-only:
  // it reads no tenant data and makes no eBay requests.
  const body = req.body && typeof req.body === "object" ? req.body : {};
  const draft = body.kind === "lot" ? buildLotItem(body.cards) : buildCardItem(body.card || body);
  return res.status(draft.ok ? 200 : 422).json({
    ok: draft.ok,
    tenantId: session.tenantId,
    preview: draft,
    errors: draft.ok ? [] : [...(draft.missing || []), ...(draft.errors || [])],
  });
}

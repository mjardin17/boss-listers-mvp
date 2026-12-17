// POST /api/setup/progress  body: { event: "orders_viewed" }
// Called by the Orders page when it loads with ?from=setup-guide. The step is
// then done because the page really loaded for this customer, and the
// response carries the recomputed guide state.

const { z } = require("zod");
const { requireSession } = require("../../../lib/requireSession");
const { recordOrdersViewed } = require("../../../lib/setupGuide/service");

const bodySchema = z.object({ event: z.enum(["orders_viewed"]) });

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireSession(req, res);
  if (!session) return;
  const parsed = bodySchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ ok: false, error: "Unknown progress event." });
  }
  try {
    const guide = await recordOrdersViewed(session);
    return res.status(200).json({ ok: true, ...guide });
  } catch (err) {
    console.error("[api/setup/progress]", err.message);
    return res.status(500).json({ ok: false, error: "Could not save your progress. Try again." });
  }
}

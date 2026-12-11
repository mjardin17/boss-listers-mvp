// POST { ids: string[] }
// Turns pile items into one variation draft, using the same save the
// variation builder at /channels/create-listing already uses. Nothing is posted.
import type { NextApiRequest, NextApiResponse } from "next";
import { buildVariationDraft } from "../../../lib/intake/batchPlan";
import { getItem, type IntakeItem } from "../../../lib/intake/store";

const { requireSession } = require("../../../lib/requireSession");
const { saveDraft } = require("../../../lib/variationDrafts");
const { draftsDb } = require("../../../lib/variationDraftsDb");

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireSession(req, res);
  if (!session) return;
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return res.status(503).json({ ok: false, error: "Supabase not configured" });
  }
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.map((id: unknown) => String(id)).slice(0, 50) : [];
  const items: IntakeItem[] = [];
  for (const id of ids) {
    const found = getItem(session.tenantId, id);
    if (found) items.push(found);
  }
  const built = buildVariationDraft(items);
  if (!built.ok) return res.status(400).json({ ok: false, error: built.error });
  try {
    const result = await saveDraft(draftsDb(session.tenantId), built.draft);
    return res.status(200).json({
      ok: true,
      ...result,
      href: `/channels/create-listing?parent_sku=${encodeURIComponent(result.parent_sku)}`,
    });
  } catch (err: any) {
    const status = err.statusCode || 500;
    return res.status(status).json({ ok: false, error: err.message || "Could not save the variation draft." });
  }
}

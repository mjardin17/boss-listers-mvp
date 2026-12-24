// GET ?id= -> one approved solo draft; ?groupId= -> one approved, hand-grouped Lounge draft;
// ?parentSku= -> one approved, hand-grouped saved stock variation draft. Read-only: category
// rules and seller policies only. Nothing is created, changed or posted, on eBay or elsewhere.
import type { NextApiRequest, NextApiResponse } from "next";
import { getItem, type IntakeItem } from "../../../lib/intake/store";
import { getGroupDraft, getGroupDraftByKey } from "../../../lib/intake/groupDrafts";
import { dryRunEbayDraft, dryRunEbayVariationDraft, previewOf, variationPreviewOf, type EbayReads } from "../../../lib/intake/ebayDraft";

const { requireSession } = require("../../../lib/requireSession");
const { createDraftsDb, loadDraft } = require("../../../lib/variationDrafts");

export type VariationPreviewDeps = { ebayReads?: EbayReads; loadStock?: (tenantId: string, parentSku: string) => Promise<any> };

/** The read-only route is injectable so tests never need a live eBay or Supabase client. */
export function previewHandler(deps: VariationPreviewDeps = {}) {
  return async (req: NextApiRequest, res: NextApiResponse) => {
    if (req.method !== "GET") {
      res.setHeader("Allow", "GET");
      return res.status(405).json({ ok: false, error: "Method not allowed" });
    }
    const session = await requireSession(req, res);
    if (!session) return;
    res.setHeader("Cache-Control", "private, no-store, max-age=0");
    const groupId = String(req.query.groupId || "").trim();
    const parentSku = String(req.query.parentSku || "").trim();
    const id = String(req.query.id || "").trim();
    if ([groupId, parentSku, id].filter(Boolean).length > 1) return res.status(400).json({ ok: false, error: "Give one draft to preview: id, groupId, or parentSku." });
    if (groupId || parentSku) {
      let stock: any = null;
      let group: ReturnType<typeof getGroupDraft> = null;
      if (groupId) group = getGroupDraft(session.tenantId, groupId) || getGroupDraftByKey(session.tenantId, groupId);
      else {
        try { stock = await (deps.loadStock || ((tenant, sku) => loadDraft(createDraftsDb(tenant), sku)))(session.tenantId, parentSku); }
        catch (err: any) { return res.status(err?.statusCode === 503 ? 503 : 500).json({ ok: false, error: err?.statusCode === 503 ? "Variation draft storage is not available right now." : "Could not read this variation draft." }); }
      }
      if (!group && !stock) return res.status(404).json({ ok: false, error: "No such variation draft." });
      const items = group?.variations.map((v) => getItem(session.tenantId, v.itemId)).filter((item): item is IntakeItem => Boolean(item)) || [];
      const dry = await dryRunEbayVariationDraft({ group, stock, items, tenantId: session.tenantId }, deps.ebayReads);
      if (dry.gate) return res.status(dry.gate.status).json({ ok: false, error: dry.gate.error });
      return res.status(200).json({ ok: true, preview: variationPreviewOf(dry) });
    }
    const item = getItem(session.tenantId, id);
    if (!item) return res.status(404).json({ ok: false, error: "No such draft." });
    if (item.status !== "approved") return res.status(409).json({ ok: false, error: "Approve this draft first." });
    return res.status(200).json({ ok: true, preview: previewOf(await dryRunEbayDraft(item, deps.ebayReads)) });
  };
}

const handler = previewHandler();
export default handler;

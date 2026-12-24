// GET -> the tenant's group drafts (variation listing drafts).
// POST { action, ... } -> mutate a group draft:
//   { action: "approve", id }          -> marks ready (nothing posted live)
//   { action: "removeVariation", groupKey, itemId } -> pull a variation out (solo)
//   { action: "splitToSolo", groupKey, itemId }      -> mark a variation for solo split
//   { action: "editPrice", groupKey, itemId, price } -> set price suggestion
//   { action: "editLocation", groupKey, itemId, location } -> set shelf/bin/box
import type { NextApiRequest, NextApiResponse } from "next";
import { listGroupDrafts, getGroupDraft, getGroupDraftByKey, approveGroupDraft, removeVariation, markSplitToSolo, editVariationPrice, editVariationLocation, editGroupTitle } from "../../../lib/intake/groupDrafts";

const { requireSession } = require("../../../lib/requireSession");
const { enforceTenantRateLimit } = require("../../../lib/rateLimit");
const { isHandGrouped } = require("../../../lib/variationDrafts");

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const session = await requireSession(req, res);
  if (!session) return;
  const tenantId = session.tenantId;

  if (req.method === "GET") {
    const drafts = listGroupDrafts(tenantId);
    return res.status(200).json({ ok: true, drafts });
  }

  if (req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  if (!enforceTenantRateLimit(session, res, "intake-group-drafts", { max: 60 })) return;

  const { action } = req.body || {};
  switch (action) {
    case "approve": {
      const { id } = req.body || {};
      const current = getGroupDraft(tenantId, id);
      if (!current) return res.status(404).json({ ok: false, error: "Group draft not found." });
      if (!isHandGrouped(current)) return res.status(409).json({ ok: false, error: "Only items Joshua hand-groups can be approved as a variation listing." });
      const draft = approveGroupDraft(tenantId, id);
      if (!draft) return res.status(404).json({ ok: false, error: "Group draft not found." });
      return res.status(200).json({ ok: true, draft });
    }
    case "removeVariation": {
      const { groupKey, itemId } = req.body || {};
      const draft = removeVariation(tenantId, groupKey, itemId);
      if (!draft) return res.status(404).json({ ok: false, error: "Group draft not found." });
      return res.status(200).json({ ok: true, draft });
    }
    case "splitToSolo": {
      const { groupKey, itemId } = req.body || {};
      const draft = markSplitToSolo(tenantId, groupKey, itemId);
      if (!draft) return res.status(404).json({ ok: false, error: "Group draft not found." });
      return res.status(200).json({ ok: true, draft });
    }
    case "editPrice": {
      const { groupKey, itemId, price } = req.body || {};
      const draft = editVariationPrice(tenantId, groupKey, itemId, price);
      if (!draft) return res.status(404).json({ ok: false, error: "Group draft not found." });
      return res.status(200).json({ ok: true, draft });
    }
    case "editLocation": {
      const { groupKey, itemId, location } = req.body || {};
      const draft = editVariationLocation(tenantId, groupKey, itemId, location);
      if (!draft) return res.status(404).json({ ok: false, error: "Group draft not found." });
      return res.status(200).json({ ok: true, draft });
    }
    case "editTitle": {
      const { id, title } = req.body || {};
      const draft = editGroupTitle(tenantId, id, title);
      if (!draft) return res.status(404).json({ ok: false, error: "Group draft not found." });
      return res.status(200).json({ ok: true, draft });
    }
    default:
      return res.status(400).json({ ok: false, error: "Unknown action." });
  }
}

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
      if (current.ebayListing) return res.status(409).json({ ok: false, error: "This variation draft is already listed on eBay." });
      if (!isHandGrouped(current)) return res.status(409).json({ ok: false, error: "Only items Joshua hand-groups can be approved as a variation listing." });
      const draft = approveGroupDraft(tenantId, id);
      if (!draft) return res.status(404).json({ ok: false, error: "Group draft not found." });
      return res.status(200).json({ ok: true, draft });
    }
    case "removeVariation": {
      const { groupKey, itemId } = req.body || {};
      if (getGroupDraftByKey(tenantId, groupKey)?.ebayListing) return res.status(409).json({ ok: false, error: "This group is already listed on eBay. Use the confirmed pull-back action." });
      const draft = removeVariation(tenantId, groupKey, itemId);
      if (!draft) return res.status(404).json({ ok: false, error: "Group draft not found." });
      return res.status(200).json({ ok: true, draft });
    }
    case "splitToSolo": {
      const { groupKey, itemId } = req.body || {};
      if (getGroupDraftByKey(tenantId, groupKey)?.ebayListing) return res.status(409).json({ ok: false, error: "This group is already listed on eBay. Use the confirmed pull-back action." });
      const draft = markSplitToSolo(tenantId, groupKey, itemId);
      if (!draft) return res.status(404).json({ ok: false, error: "Group draft not found." });
      return res.status(200).json({ ok: true, draft });
    }
    case "editPrice": {
      const { groupKey, itemId, price } = req.body || {};
      const current = getGroupDraftByKey(tenantId, groupKey);
      if (current?.ebayListing) return res.status(409).json({ ok: false, error: "This option is live on eBay. Use the confirmed option edit." });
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
      if (getGroupDraft(tenantId, id)?.ebayListing) return res.status(409).json({ ok: false, error: "This group is already listed on eBay. Its title cannot be changed here." });
      const draft = editGroupTitle(tenantId, id, title);
      if (!draft) return res.status(404).json({ ok: false, error: "Group draft not found." });
      return res.status(200).json({ ok: true, draft });
    }
    default:
      return res.status(400).json({ ok: false, error: "Unknown action." });
  }
}

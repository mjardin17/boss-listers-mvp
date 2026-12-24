// POST { id, check } -> puts one approved draft live on eBay. eBay only, no other site.
// For a draft that is already live it only ties the stock item to the listing, if that is still missing.
// `check` comes from the preview the seller confirmed (GET /api/intake/ebay-preview).
import type { NextApiRequest, NextApiResponse } from "next";
import { getItem } from "../../../lib/intake/store";
import { postDraftToEbay } from "../../../lib/intake/ebayPost";
import { variationHandler } from "./ebay-variation";

const { requireSession } = require("../../../lib/requireSession");
const { gateTrialAction, recordTrialAction } = require("../../../lib/trial/trialGate");

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  if (req.body?.groupId || req.body?.parentSku) return variationHandler()(req, res);
  const session = await requireSession(req, res);
  if (!session) return;
  const id = String(req.body?.id || "");
  try {
    // Same free-trial rule as every other eBay post. A draft that is already listed costs nothing.
    const item = getItem(session.tenantId, id);
    if (item && !item.ebayListing && !(await gateTrialAction(session, res, "publish"))) return;
    const out = await postDraftToEbay(session.tenantId, id, String(req.body?.check || ""));
    if (out.posted) {
      // The listing is live by now, so a counting problem must not read as a failed post.
      await recordTrialAction(session, "publish", out.body.item?.sku || id).catch((err: Error) => console.error("[intake/ebay-post] trial count", err.message));
    }
    return res.status(out.status).json(out.body);
  } catch (err: any) {
    console.error("[intake/ebay-post]", err?.message);
    return res.status(500).json({ ok: false, error: "Could not finish. Tap Post to eBay again: it checks eBay first and won't list it twice." });
  }
}

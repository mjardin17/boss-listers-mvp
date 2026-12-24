// GET -> locally saved live eBay variation status (read-only).
// POST -> post one inventory item group, pull it back, or edit one option. eBay only.
// The explicit Confirm and preview fingerprint are checked again by the shared service.
import type { NextApiRequest, NextApiResponse } from "next";
import { actOnEbayVariation, variationStatus, variationTarget, type VariationAction, type VariationDeps } from "../../../lib/intake/ebayVariationPost";

const { requireSession } = require("../../../lib/requireSession");
const trial = require("../../../lib/trial/trialGate");

type Trial = { gate?: (session: any, res: NextApiResponse) => Promise<boolean>; record?: (session: any, id: string) => Promise<any> };

export function variationHandler(deps: VariationDeps = {}, trialDeps: Trial = {}) {
  return async (req: NextApiRequest, res: NextApiResponse) => {
    if (req.method !== "GET" && req.method !== "POST") {
      res.setHeader("Allow", "GET, POST");
      return res.status(405).json({ ok: false, error: "Method not allowed" });
    }
    const session = await requireSession(req, res);
    if (!session) return;
    res.setHeader("Cache-Control", "private, no-store, max-age=0");
    try {
      if (req.method === "GET") {
        if (req.query.id || (req.query.groupId && req.query.parentSku)) return res.status(400).json({ ok: false, error: "Pick one variation draft: groupId or parentSku, not a solo id." });
        const out = await variationStatus(session.tenantId, { groupId: String(req.query.groupId || ""), parentSku: String(req.query.parentSku || "") }, deps);
        return res.status(out.status).json(out.body);
      }
      const input = (req.body || {}) as VariationAction;
      if ((req.body?.id && (input.groupId || input.parentSku)) || (input.groupId && input.parentSku)) return res.status(400).json({ ok: false, error: "Pick one variation draft: groupId or parentSku, not a solo id." });
      const selected = variationTarget(input);
      if (selected.error) return res.status(400).json({ ok: false, error: selected.error });
      const operation = input.operation || "post";
      const explicit = input.confirm === "CONFIRM" || input.confirm === true || input.confirmed === true || input.confirmLive === "PUBLISH_LIVE" || (operation === "post" && input.confirm === "PUBLISH_LIVE");
      if (operation === "post" && explicit && (input.platform === undefined || input.platform === "ebay") && (input.platforms === undefined || (Array.isArray(input.platforms) && input.platforms.length > 0 && input.platforms.every((p) => p === "ebay")))) {
        const current = await variationStatus(session.tenantId, selected, deps);
        if (current.status === 404) return res.status(404).json(current.body);
        if (!current.body.listing?.id) {
          const allowed = await (trialDeps.gate || ((s, r) => trial.gateTrialAction(s, r, "publish")))(session, res);
          if (!allowed) return res.writableEnded ? undefined : res.status(403).json({ ok: false, error: "The eBay post is not available right now." });
        }
      }
      const out = await actOnEbayVariation(session.tenantId, { ...input, operation }, deps);
      if (out.posted) await (trialDeps.record || ((s, id) => trial.recordTrialAction(s, "publish", id)))(session, out.body.listing?.id || selected.groupId || selected.parentSku).catch((error: Error) => console.error("[intake/ebay-variation] trial count", error.message));
      return res.status(out.status).json(out.body);
    } catch (error: any) {
      console.error("[intake/ebay-variation]", error?.message);
      return res.status(error?.statusCode === 503 ? 503 : 500).json({ ok: false, error: error?.statusCode === 503 ? "Variation draft storage is not available right now." : "Could not finish. Nothing else was started; check eBay before trying again." });
    }
  };
}

export default variationHandler();

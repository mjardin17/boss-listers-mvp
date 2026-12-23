// POST { policyId } -> use this eBay shipping policy for all drafts. Saved here only; eBay is not changed.
import type { NextApiRequest, NextApiResponse } from "next";

const { requireSession } = require("../../../lib/requireSession");
const { saveShippingPolicyId } = require("../../../lib/ebaySettings");

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireSession(req, res);
  if (!session) return;
  const policyId = String(req.body?.policyId || "");
  if (!/^[\w-]{1,64}$/.test(policyId)) return res.status(400).json({ ok: false, error: "Pick a shipping policy first." });
  try {
    saveShippingPolicyId(session.tenantId, policyId);
  } catch (err: any) {
    console.error("[intake/ebay-shipping]", err?.message);
    return res.status(500).json({ ok: false, error: "Could not save your shipping choice. Nothing changed." });
  }
  return res.status(200).json({ ok: true });
}

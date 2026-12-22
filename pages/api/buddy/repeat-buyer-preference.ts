import type { NextApiRequest, NextApiResponse } from "next";
const { requireOwnerSession } = require("../../../lib/requireSession");
const { createClient } = require("@supabase/supabase-js");

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") { res.setHeader("Allow", "POST"); return res.status(405).json({ ok: false, error: "Method not allowed" }); }
  const owner = await requireOwnerSession(req, res);
  if (!owner) return;
  const buyerKeyHash = String(req.body?.buyerKeyHash || "").toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(buyerKeyHash)) return res.status(400).json({ ok: false, error: "Invalid repeat-buyer reference." });
  if (req.body?.optedOut !== true) return res.status(400).json({ ok: false, error: "This action only records an opt-out." });
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) return res.status(503).json({ ok: false, error: "Preference storage is not configured." });
  const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
  const { error } = await db.from("repeat_buyer_preferences").upsert({ tenant_id: owner.tenantId, buyer_key_hash: buyerKeyHash, opted_out: true, reason: "owner_marked", updated_at: new Date().toISOString() }, { onConflict: "tenant_id,buyer_key_hash" });
  if (error) return res.status(503).json({ ok: false, error: "Could not save the opt-out." });
  return res.status(200).json({ ok: true, optedOut: true });
}

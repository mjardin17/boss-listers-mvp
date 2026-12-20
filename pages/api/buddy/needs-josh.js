const { requireOwnerSession } = require("../../../lib/requireSession");
const { createClient } = require("@supabase/supabase-js");
const { collectNeedsJosh } = require("../../../lib/buddy/needsJosh");

export default async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const owner = await requireOwnerSession(req, res);
  if (!owner) return;
  const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
  const result = await collectNeedsJosh({ db, env: process.env });
  return res.status(200).json({ ok: true, checkedAt: new Date().toISOString(), ...result });
}

// POST /empire/books/draft { title, description, price?, keywords?, cover_url?, cover_file?, targets?, author?, book_id?, dryRun? }
// An approved Orchestra book becomes a DRAFT listing package in the owner's stock list: unlisted, not approved,
// nothing posted to any selling site. Josh says yes on his phone in the Stock page. Needs X-Empire-Key.
const { loadEnvConfig } = require("@next/env");
const { requireEmpireKey } = require("../../../../lib/requireEmpireKey");
const { addBookDraft, ownerTenantId } = require("../../../../lib/empireContract");
const { insertStockItem } = require("../../../../lib/supabaseInventory");

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  if (!requireEmpireKey(req, res)) return;
  loadEnvConfig(process.cwd());
  const tenantId = ownerTenantId();
  if (!tenantId) return res.status(503).json({ ok: false, error: "PLATFORM_OWNER_TENANT_ID is not set" });
  try {
    const out = await addBookDraft({ tenantId, input: req.body, insertStockItem });
    return res.status(out.status).json(out.body);
  } catch (err) {
    console.error("[empire/books/draft]", err.message);
    return res.status(502).json({ ok: false, error: "That could not be saved right now" });
  }
}

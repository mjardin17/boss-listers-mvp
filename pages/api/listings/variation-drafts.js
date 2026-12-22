// Variation-listing drafts: save / reopen / list / delete — parent shell + option rows,
// all as products rows through the existing inventory upsert (lib/variationDrafts.js).
//   GET    ?parent_sku=…   reopen one draft (parent + options in order)
//   GET                    list every draft shell
//   POST   {parent, variations, buying}   save (upsert; refuses published rows)
//   DELETE ?parent_sku=…   delete a draft (refuses published rows)
// Session required; tenant always comes from the session. Nothing here posts anywhere —
// publishing happens only through /api/channels/ebay/create-listing after OK.
const { requireSession } = require("../../../lib/requireSession");
const { upsertTenantProduct } = require("../../../lib/supabaseInventory");
const { saveDraft, loadDraft, listDrafts, deleteDraft } = require("../../../lib/variationDrafts");

const SUPABASE_URL = process.env.SUPABASE_URL;
const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

function headers() {
  return {
    apikey: SERVICE_ROLE_KEY,
    Authorization: `Bearer ${SERVICE_ROLE_KEY}`,
    "Content-Type": "application/json",
  };
}

/** The one products-table adapter variationDrafts talks to. */
function draftsDb(tenantId) {
  const tenant = encodeURIComponent(tenantId);
  const rest = async (path, opts = {}) => {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, { ...opts, headers: { ...headers(), ...(opts.headers || {}) } });
    const text = await res.text();
    if (!res.ok) throw Object.assign(new Error(text.slice(0, 300)), { statusCode: res.status >= 500 ? res.status : 400 });
    return text ? JSON.parse(text) : null;
  };
  return {
    async find(sku) {
      const rows = await rest(`products?sku=${encodeURIComponent(sku)}&tenant_id=eq.${tenant}&select=*&limit=1`);
      return rows && rows[0] ? rows[0] : null;
    },
    async upsert(row) {
      return upsertTenantProduct(tenantId, row);
    },
    async listChildren(parentSku) {
      return rest(
        `products?parent_sku=${encodeURIComponent(parentSku)}&tenant_id=eq.${tenant}` +
          `&select=*&order=variation_position.asc,created_at.asc&limit=300`
      );
    },
    async listShells() {
      return rest(
        `products?tenant_id=eq.${tenant}&status=eq.draft&listing_config=not.is.null` +
          `&select=sku,title,listing_config,status,updated_at&order=updated_at.desc&limit=100`
      );
    },
    async remove(sku) {
      await rest(`products?sku=${encodeURIComponent(sku)}&tenant_id=eq.${tenant}&status=eq.draft`, {
        method: "DELETE",
        headers: { Prefer: "return=minimal" },
      });
    },
  };
}

export default async function handler(req, res) {
  const session = await requireSession(req, res);
  if (!session) return;
  if (!SUPABASE_URL || !SERVICE_ROLE_KEY) {
    return res.status(503).json({ ok: false, error: "Supabase not configured" });
  }
  const db = draftsDb(session.tenantId);

  try {
    if (req.method === "GET") {
      const { parent_sku: parentSku } = req.query;
      if (parentSku) {
        const draft = await loadDraft(db, String(parentSku));
        if (!draft) return res.status(404).json({ ok: false, error: "No such draft" });
        return res.status(200).json({ ok: true, draft });
      }
      const drafts = await listDrafts(db, session.tenantId);
      return res.status(200).json({ ok: true, drafts });
    }

    if (req.method === "POST") {
      const result = await saveDraft(db, req.body || {});
      return res.status(200).json({ ok: true, ...result });
    }

    if (req.method === "DELETE") {
      const { parent_sku: parentSku } = req.query;
      if (!parentSku) return res.status(400).json({ ok: false, error: "Missing parent_sku" });
      const result = await deleteDraft(db, String(parentSku));
      return res.status(200).json({ ok: true, ...result });
    }

    res.setHeader("Allow", "GET, POST, DELETE");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  } catch (err) {
    const status = err.statusCode || 500;
    if (status < 500) console.error("[variation-drafts]", err.code || "error", err.message);
    return res.status(status).json({ ok: false, code: err.code || "internal_error", error: err.message });
  }
}

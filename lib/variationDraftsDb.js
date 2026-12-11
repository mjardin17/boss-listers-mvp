// lib/variationDraftsDb.js
// The one products-table adapter the variation-draft routes talk to.
// Intake uses the same adapter so a pile can open the existing variation builder
// instead of keeping a second draft store.

const { upsertTenantProduct } = require("./supabaseInventory");

function headers() {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  return {
    apikey: key,
    Authorization: `Bearer ${key}`,
    "Content-Type": "application/json",
  };
}

function draftsDb(tenantId) {
  const tenant = encodeURIComponent(tenantId);
  const rest = async (path, opts = {}) => {
    const res = await fetch(`${process.env.SUPABASE_URL}/rest/v1/${path}`, { ...opts, headers: { ...headers(), ...(opts.headers || {}) } });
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

module.exports = { draftsDb };

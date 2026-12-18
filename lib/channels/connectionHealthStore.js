// lib/channels/connectionHealthStore.js
// Persistence for connection health, one row per tenant and store. Goes through
// the shared REST wrapper (service role, always tenant-scoped). Stores a status
// word and a short code only; never a token, never an upstream error body.

const { rest } = require("../supabaseRest");

function enc(v) {
  return encodeURIComponent(String(v));
}

async function upsertHealth(row, env = process.env) {
  const body = {
    tenant_id: row.tenantId,
    platform: row.platform,
    status: row.status,
    reason_code: row.reasonCode || null,
    checked_at: row.checkedAt,
    updated_at: new Date().toISOString(),
  };
  return rest(env, "POST", "/store_connection_health?on_conflict=tenant_id,platform", body, {
    Prefer: "resolution=merge-duplicates,return=representation",
  });
}

/** Health rows for one tenant (or the owner tenant for shared platforms). */
async function listHealth(tenantId, env = process.env) {
  const rows = await rest(
    env,
    "GET",
    `/store_connection_health?select=platform,status,reason_code,checked_at&tenant_id=eq.${enc(tenantId)}`
  );
  return rows || [];
}

module.exports = { upsertHealth, listHealth };

// lib/channels/connectionHealthStore.js
// Persistence for connection health, one row per tenant and store. Goes through
// the shared REST wrapper (service role, always tenant-scoped). Stores a status
// word, a short code, the last time the account really worked, a plain-words
// reason and the one-tap fix link — never a token, never an upstream error body.

const { rest } = require("../supabaseRest");

function enc(v) {
  return encodeURIComponent(String(v));
}

const UPSERT_PATH = "/store_connection_health?on_conflict=tenant_id,platform";
const UPSERT_HEADERS = { Prefer: "resolution=merge-duplicates,return=representation" };

async function upsertHealth(row, env = process.env) {
  const body = {
    tenant_id: row.tenantId,
    platform: row.platform,
    status: row.status,
    reason_code: row.reasonCode || null,
    checked_at: row.checkedAt,
    updated_at: new Date().toISOString(),
  };
  // Key Keeper Step 2 details: last time it really worked, the plain-words
  // reason Joshua sees, and the fix link. All optional.
  const details = {};
  if (row.reasonText) details.reason_text = String(row.reasonText).slice(0, 300);
  if (row.fixUrl) details.fix_url = String(row.fixUrl).slice(0, 200);
  if (row.lastOkAt) details.last_ok_at = row.lastOkAt;
  const hasDetails = Object.keys(details).length > 0;
  try {
    return await rest(env, "POST", UPSERT_PATH, hasDetails ? { ...body, ...details } : body, UPSERT_HEADERS);
  } catch (error) {
    // The detail columns arrive with migration 202612270001. Until it is applied
    // the check still runs and the status still saves — just without the extras.
    const text = String((error && error.message) || error);
    if (hasDetails && /column|schema cache|PGRST204|42703/i.test(text)) {
      return rest(env, "POST", UPSERT_PATH, body, UPSERT_HEADERS);
    }
    throw error;
  }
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

/**
 * Health rows including the Key Keeper details (last_ok_at, reason_text, fix_url).
 * Falls back to the original columns when migration 202612270001 is not applied,
 * so callers always get the last-known status instead of an error.
 */
async function listHealthDetailed(tenantId, env = process.env) {
  try {
    const rows = await rest(
      env,
      "GET",
      `/store_connection_health?select=platform,status,reason_code,reason_text,fix_url,last_ok_at,checked_at&tenant_id=eq.${enc(tenantId)}`
    );
    return rows || [];
  } catch {
    try {
      return await listHealth(tenantId, env);
    } catch {
      return [];
    }
  }
}

module.exports = { upsertHealth, listHealth, listHealthDetailed };

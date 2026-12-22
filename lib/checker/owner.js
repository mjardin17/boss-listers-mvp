"use strict";

/**
 * Resolves the single owner user_id for a tenant from tenant_members.
 * Never guesses when 0 or 2+ owners exist; returns { ok, userId, reason }.
 */
async function resolveOwnerUserId(db, tenantId) {
  if (!db || !tenantId) {
    return { ok: false, userId: null, reason: "Checker could not look up the owner account." };
  }
  try {
    const { data, error } = await db
      .from("tenant_members")
      .select("user_id")
      .eq("tenant_id", tenantId)
      .eq("role", "owner")
      .limit(2);
    if (error) {
      return { ok: false, userId: null, reason: "Checker could not look up the owner account." };
    }
    const rows = Array.isArray(data) ? data.filter((r) => r && r.user_id) : [];
    if (rows.length === 0) {
      return { ok: false, userId: null, reason: "No owner account was found for this tenant." };
    }
    if (rows.length > 1) {
      return { ok: false, userId: null, reason: "Multiple owner accounts were found for this tenant; Checker cannot pick one automatically." };
    }
    return { ok: true, userId: rows[0].user_id, reason: null };
  } catch {
    return { ok: false, userId: null, reason: "Checker could not look up the owner account." };
  }
}

module.exports = { resolveOwnerUserId };

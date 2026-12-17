// lib/setupGuide/setupStore.js
// Supabase persistence for the Setup Guide. Server side only (service role).
// Routes never touch these tables directly; they go through
// lib/setupGuide/service.js.
//
// Tables (supabase/migrations/202612170001_setup_guide_and_trial.sql):
//   tenant_settings  - one row per tenant; auto_sync_enabled is the switch
//   setup_progress   - one row per (tenant, user, step): when the step was first
//                      verified done, when it was last checked, and the
//                      orders-page visit time. It is memory, not the source
//                      of truth: a step's status is always re-derived from
//                      the real checks.
//   sync_logs        - existing table, written by the inventory sync

const { rest } = require("../supabaseRest");

function enc(value) {
  return encodeURIComponent(String(value));
}

async function getAutoSyncEnabled(env, tenantId) {
  const rows = await rest(env, "GET", `/tenant_settings?select=auto_sync_enabled&tenant_id=eq.${enc(tenantId)}&limit=1`);
  return Boolean(rows && rows[0] && rows[0].auto_sync_enabled);
}

async function setAutoSyncEnabled(env, tenantId, enabled) {
  await rest(
    env,
    "POST",
    "/tenant_settings?on_conflict=tenant_id",
    { tenant_id: tenantId, auto_sync_enabled: Boolean(enabled), updated_at: new Date().toISOString() },
    { Prefer: "resolution=merge-duplicates,return=representation" },
  );
  return Boolean(enabled);
}

async function getLastSuccessfulSyncAt(env, tenantId) {
  const rows = await rest(
    env,
    "GET",
    `/sync_logs?select=started_at&tenant_id=eq.${enc(tenantId)}&status=eq.success&order=started_at.desc&limit=1`,
  );
  return rows && rows[0] ? rows[0].started_at : null;
}

async function hasManualProduct(env, tenantId) {
  const rows = await rest(env, "GET", `/products?select=id&tenant_id=eq.${enc(tenantId)}&source=eq.manual&limit=1`);
  return Array.isArray(rows) && rows.length > 0;
}

async function hasLivePublish(env, tenantId) {
  // customer_actions gets a "publish" row only after a live post really
  // succeeded on at least one site (see pages/api/post-everything.js).
  const rows = await rest(env, "GET", `/customer_actions?select=id&tenant_id=eq.${enc(tenantId)}&kind=eq.publish&limit=1`);
  return Array.isArray(rows) && rows.length > 0;
}

async function hasOrders(env, tenantId) {
  const rows = await rest(env, "GET", `/orders?select=id&tenant_id=eq.${enc(tenantId)}&limit=1`);
  return Array.isArray(rows) && rows.length > 0;
}

async function loadProgress(env, tenantId, userId) {
  const rows = await rest(
    env,
    "GET",
    `/setup_progress?select=step_id,first_done_at,last_checked_at,viewed_at&tenant_id=eq.${enc(tenantId)}&user_id=eq.${enc(userId)}`,
  );
  const map = {};
  for (const row of rows || []) {
    map[row.step_id] = {
      firstDoneAt: row.first_done_at || null,
      lastCheckedAt: row.last_checked_at || null,
      viewedAt: row.viewed_at || null,
    };
  }
  return map;
}

/** Writes only the rows whose values changed. */
async function saveProgress(env, tenantId, userId, changes) {
  for (const change of changes) {
    await rest(
      env,
      "POST",
      "/setup_progress?on_conflict=tenant_id,user_id,step_id",
      {
        tenant_id: tenantId,
        user_id: userId,
        step_id: change.stepId,
        first_done_at: change.firstDoneAt || null,
        last_checked_at: change.lastCheckedAt,
        ...(change.viewedAt ? { viewed_at: change.viewedAt } : {}),
      },
      { Prefer: "resolution=merge-duplicates,return=minimal" },
    );
  }
}

async function recordOrdersViewed(env, tenantId, userId, nowIso) {
  await rest(
    env,
    "POST",
    "/setup_progress?on_conflict=tenant_id,user_id,step_id",
    { tenant_id: tenantId, user_id: userId, step_id: "see_sales", viewed_at: nowIso, last_checked_at: nowIso },
    { Prefer: "resolution=merge-duplicates,return=minimal" },
  );
}

const defaultStore = Object.freeze({
  getAutoSyncEnabled,
  setAutoSyncEnabled,
  getLastSuccessfulSyncAt,
  hasManualProduct,
  hasLivePublish,
  hasOrders,
  loadProgress,
  saveProgress,
  recordOrdersViewed,
});

module.exports = { defaultStore };

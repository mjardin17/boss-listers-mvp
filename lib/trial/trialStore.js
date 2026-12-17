// lib/trial/trialStore.js
// Supabase persistence for the trial counter. Server side only (service role).
//
// Tables (see supabase/migrations/202612170001_setup_guide_and_trial.sql):
//   customer_actions - one row per real job done for a tenant (draft/publish/sync)
//   tenants.plan     - existing column; 'trial' for new tenants
//
// Repository rule: routes never write these tables directly, they go through
// lib/trial/trialGate.js, which goes through this file.

const { rest } = require("../supabaseRest");

const ACTION_COUNT_CAP = 1000; // a trial never gets near this; it is a sanity bound

function enc(value) {
  return encodeURIComponent(String(value));
}

async function getTenantPlan(env, tenantId) {
  const rows = await rest(env, "GET", `/tenants?select=plan&id=eq.${enc(tenantId)}&limit=1`);
  return rows && rows[0] ? rows[0].plan : null;
}

async function countActions(env, tenantId) {
  const rows = await rest(
    env,
    "GET",
    `/customer_actions?select=id&tenant_id=eq.${enc(tenantId)}&limit=${ACTION_COUNT_CAP}`,
  );
  return Array.isArray(rows) ? rows.length : 0;
}

async function insertAction(env, { tenantId, userId, kind, ref }) {
  const rows = await rest(
    env,
    "POST",
    "/customer_actions",
    {
      tenant_id: tenantId,
      user_id: userId || null,
      kind,
      ref: ref ? String(ref).slice(0, 200) : null,
    },
    { Prefer: "return=representation" },
  );
  return rows && rows[0];
}

module.exports = { getTenantPlan, countActions, insertAction };

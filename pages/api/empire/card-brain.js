// GET /empire/card-brain (rewritten from /empire/card-brain in next.config.js).
// Read-only report of confirmed Card Brain lessons for Empire OS:
// counts and plain lessons ONLY — no photos and no private prices.
// Protected by X-Empire-Key (same contract as all other /empire/* routes).

const { loadEnvConfig } = require("@next/env");
const { createClient } = require("@supabase/supabase-js");
const { requireEmpireKey } = require("../../../lib/requireEmpireKey");
const { ownerTenantId } = require("../../../lib/empireContract");
const { resolveOwnerUserId } = require("../../../lib/checker/owner");
const { createBrainStore } = require("../../../lib/cardBrain/store");
const { getPictureMemoryStatus } = require("../../../lib/cardBrain/pictureMemory");
const { buildEmpireCardBrainReport } = require("../../../lib/cardBrain/empireLessons");

async function readOwnerCardBrainFromDb(db, userId) {
  const safeSelect = async (table, queryFn) => {
    try {
      const { data, error } = await queryFn(db.from(table));
      if (error) return { missing: true, rows: [] };
      return { missing: false, rows: Array.isArray(data) ? data : [] };
    } catch {
      return { missing: true, rows: [] };
    }
  };
  const [corr, sug, runs] = await Promise.all([
    safeSelect("card_brain_corrections", (t) => t.select("id,source,was_right,reader_used,initial_confidence,set_age_bucket,finish,photo_quality,wrong_fields,split,undone_at,created_at").eq("user_id", userId).is("undone_at", null)),
    safeSelect("card_brain_rule_suggestions", (t) => t.select("id,rule_key,summary,sale_count,status,decided_at,created_at").eq("user_id", userId).eq("status", "approved")),
    safeSelect("card_brain_eval_runs", (t) => t.select("id,baseline_version,candidate_version,eval_count,baseline_accuracy,candidate_accuracy,accepted,kept_version,created_at").eq("user_id", userId).order("created_at", { ascending: false }).limit(20)),
  ]);
  return {
    migrationRequired: corr.missing && sug.missing && runs.missing,
    corrections: corr.rows,
    suggestions: sug.rows,
    evalRuns: runs.rows,
  };
}

export default async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  if (!requireEmpireKey(req, res)) return;

  loadEnvConfig(process.cwd());
  const tenantId = ownerTenantId();
  if (!tenantId) return res.status(503).json({ ok: false, error: "PLATFORM_OWNER_TENANT_ID is not set" });

  try {
    const pictureStatus = await getPictureMemoryStatus();
    let ownerUserId = null;
    let corrections = [];
    let suggestions = [];
    let evalRuns = [];
    let migrationRequired = false;

    if (process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY) {
      const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
      const resolved = await resolveOwnerUserId(db, tenantId);
      if (resolved.ok && resolved.userId) {
        ownerUserId = resolved.userId;
        const fromDb = await readOwnerCardBrainFromDb(db, ownerUserId);
        migrationRequired = fromDb.migrationRequired;
        if (!fromDb.migrationRequired) {
          corrections = fromDb.corrections;
          suggestions = fromDb.suggestions;
          evalRuns = fromDb.evalRuns;
        }
      }
    }

    if (migrationRequired && ownerUserId) {
      const localStore = createBrainStore({ userId: ownerUserId });
      const [c, s, e] = await Promise.all([
        localStore.listCorrections(),
        localStore.listRuleSuggestions(),
        localStore.listEvalRuns(),
      ]);
      corrections = c.corrections || [];
      suggestions = s.suggestions || [];
      evalRuns = e.evalRuns || [];
    }

    const report = buildEmpireCardBrainReport({ corrections, suggestions, evalRuns, pictureStatus });
    res.setHeader("Cache-Control", "no-store");
    return res.status(200).json({ ...report, migrationRequired });
  } catch (error) {
    console.error("[empire/card-brain]", error?.message || "read failed");
    return res.status(502).json({ ok: false, error: "Card Brain lessons could not be read right now" });
  }
}

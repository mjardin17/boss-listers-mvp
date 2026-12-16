"use strict";
const TABLE = "checker_results";
async function loadResults(db, tenantId) {
  const { data, error } = await db.from(TABLE).select("id,status,detail,checked_at,duration_ms,last_successful_at,consecutive_failures,group_name,name,action_url").eq("tenant_id",tenantId);
  if (error) { if (/does not exist|schema cache|42P01|PGRST205/i.test(`${error.code || ""} ${error.message || ""}`)) return { available:false, reason:"Checker history is not installed yet. Run the checker migration." }; throw new Error("Checker history could not be read."); }
  const results = Object.fromEntries((data || []).map(row => [row.id, { id:row.id,status:row.status,detail:row.detail,checkedAt:row.checked_at,durationMs:row.duration_ms,lastSuccessfulAt:row.last_successful_at,consecutiveFailures:row.consecutive_failures,group:row.group_name,name:row.name,actionUrl:row.action_url }]));
  return { available:true, results };
}
async function saveResults(db, tenantId, results) {
  const rows = results.map(x => ({ tenant_id:tenantId,id:x.id,status:x.status,detail:x.detail,checked_at:x.checkedAt,duration_ms:x.durationMs,last_successful_at:x.lastSuccessfulAt,consecutive_failures:x.consecutiveFailures,group_name:x.group,name:x.name,action_url:x.actionUrl }));
  if (!rows.length) return { available:true };
  const { error } = await db.from(TABLE).upsert(rows,{onConflict:"tenant_id,id"});
  if (error) { if (/does not exist|schema cache|42P01|PGRST205/i.test(`${error.code || ""} ${error.message || ""}`)) return { available:false,reason:"Checker history is not installed yet. Run the checker migration." }; throw new Error("Checker results could not be saved."); }
  return { available:true };
}
module.exports = { TABLE, loadResults, saveResults };

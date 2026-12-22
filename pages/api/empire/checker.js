// GET /api/empire/checker: counts and broken items for the owner tenant only.
const { createClient } = require("@supabase/supabase-js");
const { requireEmpireKey } = require("../../../lib/requireEmpireKey");
const { ownerTenantId } = require("../../../lib/empireContract");
const { loadResults, isCheckerStale } = require("../../../lib/checker/storage");
const emptyCounts = () => ({working:0,broken:0,checking_again:0,not_connected:0,cannot_check:0});
export default async function handler(req,res){
 if(req.method!=="GET"){res.setHeader("Allow","GET");return res.status(405).json({ok:false,error:"Method not allowed"});}
 if(!requireEmpireKey(req,res))return;
 const tenantId=ownerTenantId();
 if(!tenantId)return res.status(503).json({ok:false,error:"Owner tenant is not configured."});
 try{
  const db=process.env.SUPABASE_URL&&process.env.SUPABASE_SERVICE_ROLE_KEY
   ?createClient(process.env.SUPABASE_URL,process.env.SUPABASE_SERVICE_ROLE_KEY,{auth:{persistSession:false}}):null;
  const snapshot=await loadResults(db,tenantId);
  const rows=Object.values(snapshot.results||{}).sort((a,b)=>Number(b.status==="broken")-Number(a.status==="broken")||String(a.name||"").localeCompare(String(b.name||"")));
  const counts=emptyCounts();
  for(const row of rows)if(Object.hasOwn(counts,row.status))counts[row.status]++;
  const broken=rows.filter(row=>row.status==="broken").map(row=>({id:row.id,name:row.name,group:row.group,detail:String(row.detail||"").slice(0,240),checkedAt:row.checkedAt,actionUrl:row.actionUrl}));
  const stale=isCheckerStale(snapshot.lastRunAt);
  const warning=stale?(!snapshot.lastRunAt?"Checker has not completed a run yet.":"Checker has not run for three hours. Verify the hourly schedule."):null;
  res.setHeader("Cache-Control","no-store");
  return res.status(200).json({ok:true,counts,broken,lastRunAt:snapshot.lastRunAt||null,stoppedWarning:stale,warning,storage:snapshot.source,storageWarning:snapshot.reason||null});
 }catch(error){
  console.error("[empire/checker] read failed:",error.message);
  return res.status(503).json({ok:false,error:"Checker results could not be read."});
 }
}

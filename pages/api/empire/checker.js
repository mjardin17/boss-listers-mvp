// GET /api/empire/checker: counts and broken items for the owner tenant only.
const { createClient } = require("@supabase/supabase-js");
const { requireEmpireKey } = require("../../../lib/requireEmpireKey");
const { ownerTenantId } = require("../../../lib/empireContract");
const emptyCounts = () => ({working:0,broken:0,checking_again:0,not_connected:0,cannot_check:0});
export default async function handler(req,res){
 if(req.method!=="GET"){res.setHeader("Allow","GET");return res.status(405).json({ok:false,error:"Method not allowed"});}
 if(!requireEmpireKey(req,res))return;
 const tenantId=ownerTenantId();
 if(!tenantId||!process.env.SUPABASE_URL||!process.env.SUPABASE_SERVICE_ROLE_KEY)return res.status(503).json({ok:false,error:"Checker storage is not configured"});
 // Zero broken must mean the results were read, never that the read failed.
 try{
  const db=createClient(process.env.SUPABASE_URL,process.env.SUPABASE_SERVICE_ROLE_KEY,{auth:{persistSession:false}});
  const {data,error}=await db.from("checker_results").select("id,name,group_name,status,detail,checked_at,action_url").eq("tenant_id",tenantId);
  if(error)return res.status(503).json({ok:false,error:"Checker results could not be read"});
  const counts=emptyCounts();
  for(const row of data||[])if(Object.hasOwn(counts,row.status))counts[row.status]++;
  const broken=(data||[]).filter(row=>row.status==="broken").map(row=>({id:row.id,name:row.name,group:row.group_name,detail:String(row.detail||"").slice(0,240),checkedAt:row.checked_at,actionUrl:row.action_url}));
  res.setHeader("Cache-Control","no-store");return res.status(200).json({ok:true,counts,broken});
 }catch{return res.status(503).json({ok:false,error:"Checker results could not be read"});}
}

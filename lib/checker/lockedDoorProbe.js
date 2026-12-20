"use strict";
function lockedDoorProbe(entry,{baseUrl,fetchImpl=fetch,timeoutMs=5000}={}){
 return async()=>{
  if(!baseUrl)return{cannotCheck:true,detail:"No app base URL is configured for the signed-out door check."};
  const target=String(entry.path||entry.id.replace(/^route:/,"")).replace(/:([A-Za-z0-9_]+)/g,"checker-probe");
  try{
   // Deliberately no Authorization header and no body. GET is safe; POST-only routes answer 405.
   const response=await fetchImpl(new URL(target,baseUrl),{method:"GET",redirect:"manual",signal:AbortSignal.timeout(timeoutMs)});
   if([401,403,405].includes(response.status))return{ok:true,detail:`Signed-out request was stopped with HTTP ${response.status}.`};
   if(response.status===503)return{cannotCheck:true,detail:"The route or its authentication service reported unavailable; the access gate was not proven."};
   if(response.status>=500)return{cannotCheck:true,detail:"The route did not return a safe lock response; access could not be confirmed."};
   if(response.status>=200&&response.status<300)return{ok:false,detail:"The route succeeded without a signed-in session; review its access gate."};
   return{ok:false,detail:`Signed-out request returned HTTP ${response.status}, not an expected lock response.`};
  }catch(error){return{ok:false,detail:error?.name==="TimeoutError"?"Signed-out door check timed out.":"Signed-out door check could not reach the app."};}
 };
}
module.exports={lockedDoorProbe};

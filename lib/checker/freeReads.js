"use strict";
const { FEEDS } = require("../giftCards/read");
const { createTcgCsvClient } = require("../cardValue/source");
const { STORE_URL } = require("../myStore");
const APP_BASE_ENV = ["CHECKER_BASE_URL","APP_URL","NEXT_PUBLIC_APP_URL","MORNING_RUN_BASE_URL"];
const FREE_READS = [
  {id:"free:tcgdex",name:"TCGdex public API",group:"Free live reads",kind:"tcgdex"},
  {id:"free:tcgcsv",name:"TCGCSV public update feed",group:"Free live reads",kind:"tcgcsv"},
  ...FEEDS.map(feed=>({id:`free:gift:${feed.id}`,name:`Gift feed — ${feed.label}`,group:"Free live reads",kind:"gift-feed",feed})),
  {id:"free:store-home",name:"Store home page",group:"Free live reads",kind:"store-home"},
  {id:"free:empire-health",name:"Empire health endpoint",group:"Free live reads",kind:"empire-health"},
  {id:"free:supabase-storage",name:"Supabase Storage reachability",group:"Free live reads",kind:"supabase-storage"},
];
const signal = () => AbortSignal.timeout(8000);
const appBase = (env={}) => APP_BASE_ENV.map(key=>String(env[key]||"").trim()).find(Boolean) || (env.VERCEL_URL ? `https://${env.VERCEL_URL}` : "");
function makeProbe(entry,{env=process.env,fetchImpl=fetch,baseUrl=""}={}){
  return async()=>{
    try{
      if(entry.kind==="tcgdex"){
        const response=await fetchImpl("https://api.tcgdex.net/v2/en/sets/base1",{method:"GET",headers:{Accept:"application/json"},signal:signal()});
        return response.ok?{ok:true,detail:"TCGdex answered the public set read."}:{ok:false,detail:`TCGdex returned HTTP ${response.status}.`};
      }
      if(entry.kind==="tcgcsv"){
        const value=await createTcgCsvClient({fetchImpl}).getLastUpdated();
        return value?{ok:true,detail:"TCGCSV update timestamp was read."}:{ok:false,detail:"TCGCSV returned an empty update timestamp."};
      }
      if(entry.kind==="gift-feed"){
        const response=await fetchImpl(entry.feed.url,{method:"GET",headers:{Accept:"application/rss+xml, application/atom+xml, application/xml, text/xml","Range":"bytes=0-1023"},signal:signal()});
        try{await response.body?.cancel?.();}catch{}
        return response.ok?{ok:true,detail:`${entry.feed.label} feed answered the small read.`}:{ok:false,detail:`${entry.feed.label} feed returned HTTP ${response.status}.`};
      }
      const origin=baseUrl||appBase(env);
      if(entry.kind==="store-home"){
        const response=await fetchImpl(new URL("/",STORE_URL),{method:"HEAD",redirect:"manual",signal:signal()});
        return (response.status>=200&&response.status<400)||response.status===405?{ok:true,detail:"Jardin's Outpost store home answered the safe HEAD request."}:{ok:false,detail:`Store home page returned HTTP ${response.status}.`};
      }
      if(entry.kind==="empire-health"){
        if(!origin)return{cannotCheck:true,detail:"No app base URL is configured for the Empire health read."};
        const response=await fetchImpl(new URL("/api/empire/health",origin),{method:"HEAD",redirect:"manual",signal:signal()});
        return response.status===405?{ok:true,detail:"Empire health route is present and answered the side-effect-free HEAD request."}:{ok:false,detail:`Empire health route returned HTTP ${response.status} to the side-effect-free HEAD request.`};
      }
      if(entry.kind==="supabase-storage"){
        const supabase=String(env.SUPABASE_URL||"").trim();
        if(!supabase)return{cannotCheck:true,detail:"SUPABASE_URL is not configured; Storage reachability cannot be checked."};
        const response=await fetchImpl(new URL("/storage/v1/bucket",supabase),{method:"GET",headers:{Accept:"application/json"},redirect:"manual",signal:signal()});
        if(response.status<500)return{ok:true,detail:"Supabase Storage answered the unauthenticated reachability request."};
        return{ok:false,detail:`Supabase Storage returned HTTP ${response.status}.`};
      }
      return{cannotCheck:true,detail:"No free read probe is registered for this capability."};
    }catch(error){
      const isTimeout=error?.name==="TimeoutError";
      return{ok:false,detail:isTimeout?"The free public read timed out.":"The free public read could not reach its service."};
    }
  };
}
const freeReadEntries=()=>FREE_READS.map(({id,name,group})=>({id,name,group,proof:"One small, unauthenticated, read-only request to a free public endpoint.",checkType:"live_read"}));
function createFreeReadProbes(options={}){return Object.fromEntries(FREE_READS.map(entry=>[entry.id,makeProbe(entry,options)]));}
module.exports={FREE_READS,freeReadEntries,createFreeReadProbes,makeProbe,appBase};

// Calls the local Checker endpoint once; no retries because an accepted run may still be running.
const path = require("path");
const sleep = ms => new Promise(resolve=>setTimeout(resolve,ms));
const WAIT_STEP_MS=15000,MAX_WAIT_MS=15*60*1000;
async function waitForApp(base,fetchImpl=fetch,wait=sleep){for(let elapsed=0;;elapsed+=WAIT_STEP_MS){try{await fetchImpl(`${base}/api/cron/checker`,{method:"HEAD",signal:AbortSignal.timeout(60000)});return true;}catch{if(elapsed>=MAX_WAIT_MS)return false;await wait(WAIT_STEP_MS);}}}
async function callChecker({base,secret,fetchImpl=fetch,wait=sleep}){if(!(await waitForApp(base,fetchImpl,wait)))return{ok:false,line:"Checker not started: Boss Listers did not answer within 15 minutes"};try{const response=await fetchImpl(`${base}/api/cron/checker`,{method:"POST",headers:{Authorization:`Bearer ${secret}`}});return{ok:response.ok,line:`Checker ${response.status}: ${response.ok?"run finished":"run could not finish"}`};}catch{return{ok:false,line:"Checker call failed; inspect the app status before trying again."};}}
async function main(){require("dotenv").config({path:path.join(__dirname,"..",".env.local")});const secret=process.env.CRON_SECRET||process.env.MORNING_RUN_SECRET;if(!secret)throw new Error("MORNING_RUN_SECRET is missing in .env.local");const result=await callChecker({base:process.env.CHECKER_BASE_URL||process.env.MORNING_RUN_BASE_URL||"http://localhost:3001",secret});console.log(new Date().toISOString(),result.line);process.exitCode=result.ok?0:1;}
if(require.main===module)main().catch(error=>{console.error(new Date().toISOString(),error.message);process.exitCode=1;});
module.exports={callChecker};

import type { NextApiRequest, NextApiResponse } from "next";
const crypto = require("node:crypto");
const { executeChecker } = require("../checker");
export const config = { maxDuration: 600 };
function constantTimeEqual(a:string,b:string){const left=Buffer.from(a||"");const right=Buffer.from(b||"");return left.length===right.length&&crypto.timingSafeEqual(left,right);}
export default async function handler(req:NextApiRequest,res:NextApiResponse){
 if(req.method!=="GET"&&req.method!=="POST"){res.setHeader("Allow","GET, POST");return res.status(405).json({ok:false,error:"Method not allowed"});}
 const secret=process.env.CRON_SECRET||process.env.MORNING_RUN_SECRET;
 const supplied=String(req.headers.authorization||"").replace(/^Bearer\s+/i,"");
 if(!secret||!constantTimeEqual(supplied,secret))return res.status(401).json({ok:false,error:"Unauthorized"});
 const tenantId=process.env.PLATFORM_OWNER_TENANT_ID;
 if(!tenantId||!process.env.SUPABASE_URL||!process.env.SUPABASE_SERVICE_ROLE_KEY)return res.status(503).json({ok:false,error:"Checker storage or owner tenant is not configured."});
 try{return res.status(200).json({ok:true,...await executeChecker(tenantId,"",false)});}catch{return res.status(503).json({ok:false,error:"Checker could not complete. Check the storage setup and try again."});}
}

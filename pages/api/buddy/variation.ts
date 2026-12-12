// Authenticated, resumable Buddy photo-analysis chunks and final semantic grouping.
import type { NextApiRequest, NextApiResponse } from "next";
import { extractJson, generateText } from "../../../lib/assistant/providerRouter";
const { requireSession } = require("../../../lib/requireSession");
const { enforceTenantRateLimit } = require("../../../lib/rateLimit");
const { analyzeVariationChunk, groupVariationPhotos, suggestVariation, editVariation, MAX_PHOTOS, MAX_CHUNK_PHOTOS } = require("../../../lib/buddy/variation");
export const config = { api: { bodyParser: { sizeLimit: "40mb" } }, maxDuration: 180 };
const MAX_BYTES=6*1024*1024,MAX_TOTAL_BYTES=28*1024*1024;
const MIMES=["image/jpeg","image/png","image/webp","image/heic","image/heif"];
function timedFetch(url:string,init:any={}){return fetch(url,{...init,signal:init.signal||AbortSignal.timeout(45000)});}
function freeOptions(){return{fetchImpl:timedFetch,allowPaid:false,validateText:(text:string)=>extractJson(text),hold:(provider:string)=>["deepseek","openai","anthropic"].includes(provider)?"Paid models are disabled for Buddy photo analysis.":null};}
function decodePhotos(raw:any[],baseIndex=0){const photos=[];let total=0;for(let i=0;i<raw.length;i++){const p=raw[i],bytes=Buffer.from(typeof p?.imageBase64==="string"?p.imageBase64:"","base64");if(!bytes.length||bytes.length>MAX_BYTES)throw Object.assign(new Error("Each photo must be under 6 MB."),{status:400});total+=bytes.length;if(total>MAX_TOTAL_BYTES)throw Object.assign(new Error("This photo chunk is too large. Choose smaller images."),{status:413});photos.push({bytes,mime:MIMES.includes(p?.mediaType)?p.mediaType:"image/jpeg",index:Number.isInteger(p?.index)?p.index:baseIndex+i});}return photos;}
export default async function handler(req:NextApiRequest,res:NextApiResponse){
  if(req.method!=="POST"){res.setHeader("Allow","POST");return res.status(405).json({ok:false,error:"Method not allowed"});}
  const session=await requireSession(req,res);if(!session)return;
  if(!enforceTenantRateLimit(session,res,"buddy-variation",{max:150,windowMs:60_000}))return;
  try{
    const action=String(req.body?.action||"analyze_chunk");
    if(action==="edit"){const out=await editVariation({draft:req.body.draft,instruction:req.body.instruction,generateTextImpl:generateText,providerOptions:freeOptions()});return res.status(out.ok?200:400).json(out);}
    if(action==="group"){
      const rows=Array.isArray(req.body?.analyses)?req.body.analyses:[];if(rows.length>MAX_PHOTOS)return res.status(400).json({ok:false,error:`Group no more than ${MAX_PHOTOS} photos at once.`});
      const out=await groupVariationPhotos({analyses:rows,correction:req.body?.correction||"",generateTextImpl:generateText,providerOptions:freeOptions()});return res.status(out.ok?200:503).json(out);
    }
    const raw=Array.isArray(req.body?.photos)?req.body.photos:[];
    if(action==="analyze_chunk"&&raw.length>MAX_CHUNK_PHOTOS)return res.status(400).json({ok:false,error:`Analyze up to ${MAX_CHUNK_PHOTOS} photos per resumable chunk.`});
    if(raw.length>MAX_PHOTOS)return res.status(400).json({ok:false,error:`No more than ${MAX_PHOTOS} photos per batch.`});
    const photos=decodePhotos(raw,Number(req.body?.startIndex)||0);
    if(action==="suggest"){const out=await suggestVariation({photos,generateTextImpl:generateText,providerOptions:freeOptions()});return res.status(out.ok?200:503).json(out);}
    const out=await analyzeVariationChunk({photos,generateTextImpl:generateText,providerOptions:freeOptions()});return res.status(out.ok?200:503).json(out);
  }catch(error:any){const status=error?.status||error?.statusCode||500;return res.status(status).json({ok:false,error:status<500?error.message:"Photo processing failed. The completed chunks are safe; retry the failed chunk."});}
}

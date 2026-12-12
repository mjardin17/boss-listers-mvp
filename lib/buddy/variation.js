// Buddy variation photo pipeline. Vision runs in small resumable chunks; grouping uses the
// free-first provider router with paid providers held. No listing is published here.
const crypto = require("crypto");
const MAX_PHOTOS = 1000;
const MAX_CHUNK_PHOTOS = 8;
const MAX_OPTIONS = 250;
const MODELS = ["gemini-flash-latest", "gemini-2.5-flash", "gemini-flash-lite-latest"];

const EDIT_PROMPT = (draft, instruction) => `Here is a variation listing draft as JSON:\n${JSON.stringify(draft)}\nThe seller says: "${instruction}"\nApply only that change and reply with the full updated draft as strict JSON with the same shape (title, description, condition, category, options[{name,size,color,condition,quantity,price,photoIndexes,photoDetails,mainPhotoIndex}]). Keep photo groups unchanged unless explicitly asked. Never invent details.`;
function clean(text, max) { const s = text == null ? "" : String(text).trim(); return s ? s.slice(0, max) : null; }
function asBool(value){return value===true||value===1||String(value).toLowerCase()==="true";}
function wholeOrNull(v, min) { const n=Number(v); return v!==null&&v!==""&&Number.isFinite(n)&&n>=min?n:null; }
function normalizeDraft(raw, count) {
  const r=raw&&typeof raw==="object"?raw:{}; const list=Array.isArray(r.options)?r.options:[];
  const total=Math.max(0,Math.min(MAX_OPTIONS,count==null?list.length:Number(count)||0));
  const options=Array.from({length:total},(_,i)=>{const o=list[i]&&typeof list[i]==="object"?list[i]:{};const size=clean(o.size,40),color=clean(o.color,40),qty=wholeOrNull(o.quantity,0),price=wholeOrNull(o.price,0);return {
    name:clean(o.name,60)||[color,size].filter(Boolean).join(" / ")||`Option ${i+1}`,size,color,
    condition:["New","Used","Unknown"].includes(o.condition)?o.condition:null,
    quantity:qty==null?1:Math.floor(qty),price:price==null?null:Math.round(price*100)/100,
    photoIndexes:Array.isArray(o.photoIndexes)?[...new Set(o.photoIndexes.map(Number).filter(Number.isInteger))]:[],
    photoDetails:Array.isArray(o.photoDetails)?o.photoDetails.map(p=>({index:Number(p.index),role:["front","back","tag","detail","flaw","other"].includes(p.role)?p.role:"other",blurry:asBool(p.blurry),duplicateOf:Number.isInteger(p.duplicateOf)?p.duplicateOf:null})):[],
    mainPhotoIndex:Number.isInteger(o.mainPhotoIndex)?o.mainPhotoIndex:null,
  }});
  return {title:clean(r.title,80)||"",description:clean(r.description,2000)||"",condition:["New","Used","Unknown"].includes(r.condition)?r.condition:"Used",category:clean(r.category,80),options};
}
function parseJson(text){const s=String(text||"").trim().replace(/^```(?:json)?\s*/i,"").replace(/\s*```$/," ");return JSON.parse(s);}
function freeOnlyOptions(options={}){return {...options,hold:(provider)=>["deepseek","openai","anthropic"].includes(provider)?"paid providers disabled for Buddy photo workflow":(options.hold?options.hold(provider):null)};}
function imageHash(bytes){return crypto.createHash("sha256").update(bytes).digest("hex");}
const CHUNK_SYSTEM="Analyze reseller product photos conservatively. Only report details visible in the image. Never guess. Return strict JSON.";
function chunkPrompt(photos){return `Analyze each attached photo independently. Photo indexes are global and given below. For EVERY input photo return one row: {index, identity (short visual identity for matching the same physical item across shots), description (visible features, <=120 chars), size, color, condition (New|Used|Unknown), role (front|back|tag|detail|flaw|other), blurry (boolean), duplicateOf (global index or null)}. Detect exact duplicates from matching image appearance when possible. Do not assume neighboring photos belong together.\n${photos.map(p=>`Photo index ${p.index}:`).join("\n")}`;}
async function analyzeVariationChunk({photos,generateTextImpl,providerOptions={}}){
  if(!Array.isArray(photos)||!photos.length||photos.length>MAX_CHUNK_PHOTOS)return{ok:false,error:`A photo chunk must contain 1 to ${MAX_CHUNK_PHOTOS} images.`};
  if(typeof generateTextImpl!=="function")return{ok:false,error:"No free vision provider is available."};
  try{
    const result=await generateTextImpl({system:CHUNK_SYSTEM,prompt:chunkPrompt(photos),images:photos.map(p=>({mediaType:p.mime||"image/jpeg",base64:Buffer.from(p.bytes).toString("base64")})),temperature:0.1,maxTokens:2500},freeOnlyOptions(providerOptions));
    const parsed=parseJson(result.text), rows=Array.isArray(parsed.photos)?parsed.photos:Array.isArray(parsed.items)?parsed.items:[];
    const seenHash=new Map();
    const analyses=photos.map((photo,i)=>{
      const index=Number.isInteger(photo.index)?photo.index:i; const row=rows.find(x=>Number(x.index)===index)||rows[i]||{}; const hash=imageHash(photo.bytes);
      const duplicateOf=seenHash.get(hash)??(Number.isInteger(Number(row.duplicateOf))?Number(row.duplicateOf):null); if(!seenHash.has(hash))seenHash.set(hash,index);
      return {index,identity:clean(row.identity||row.description,120)||`Unidentified photo ${index+1}`,description:clean(row.description,160)||"",size:clean(row.size,40),color:clean(row.color,40),condition:["New","Used","Unknown"].includes(row.condition)?row.condition:"Unknown",role:["front","back","tag","detail","flaw","other"].includes(row.role)?row.role:"other",blurry:asBool(row.blurry),duplicateOf:duplicateOf===index?null:duplicateOf,sha256:hash,provider:result.provider||null,model:result.model||null};
    });
    return{ok:true,analyses,provider:result.provider,model:result.model};
  }catch(error){return{ok:false,error:String(error?.message||error).slice(0,240)};}
}
const GROUP_SYSTEM="You are a product-photo grouping assistant. Group images of the same physical item together regardless of upload order. Different sizes/colors/conditions of the same product are separate buyer options under one parent listing. Only use supplied visual observations; do not hallucinate.";
async function groupVariationPhotos({analyses,correction="",generateTextImpl,providerOptions={}}){
  const rows=Array.isArray(analyses)?analyses.filter(x=>x.index!=null&&Number.isInteger(Number(x.index))).map(x=>({index:Number(x.index),identity:clean(x.identity,120),description:clean(x.description,140),size:clean(x.size,40),color:clean(x.color,40),condition:x.condition,role:x.role,blurry:asBool(x.blurry),duplicateOf:x.duplicateOf!=null&&Number.isInteger(Number(x.duplicateOf))?Number(x.duplicateOf):null,sha256:clean(x.sha256,64)})):[];
  const firstHash=new Map();for(const row of rows){if(row.sha256&&firstHash.has(row.sha256))row.duplicateOf=firstHash.get(row.sha256);else if(row.sha256)firstHash.set(row.sha256,row.index);}
  if(rows.length<2)return{ok:false,error:"Analyze at least two photos before grouping."};
  if(rows.length>MAX_PHOTOS)return{ok:false,error:`This batch exceeds ${MAX_PHOTOS} photos.`};
  if(typeof generateTextImpl!=="function")return{ok:false,error:"No free text model is available to group these photos."};
  const compact=rows.map(({sha256,...row})=>row);
  const prompt=`Group all ${rows.length} analyzed photos by the SAME physical item, not by upload order. Output strict JSON: {"title":string,"description":string,"category":string|null,"groups":[{"itemName":string,"size":string|null,"color":string|null,"condition":"New"|"Used"|"Unknown","photoIndexes":[global indexes],"mainPhotoIndex":global index,"photos":[{"index":global index,"role":"front|back|tag|detail|flaw|other","blurry":boolean,"duplicateOf":global index|null}]}]}. Each index must occur exactly once in photoIndexes. Choose a sharp, clear front/hero image as mainPhotoIndex; never choose a blurry or duplicate photo if a clear one exists. Put the same pair of jeans (same physical item) together even when photos are scattered. Split different sizes/colors/items into options. Keep every shot, including flaws and tags.\n${correction?`Seller correction to apply exactly: ${String(correction).slice(0,500)}\n`:""}Photo observations:\n${JSON.stringify(compact)}`;
  try{
    const result=await generateTextImpl({system:GROUP_SYSTEM,prompt,temperature:0.1,maxTokens:7000},freeOnlyOptions(providerOptions));
    const parsed=parseJson(result.text), proposed=Array.isArray(parsed.groups)?parsed.groups:[];
    const byIndex=new Map(rows.map(r=>[r.index,r]));const used=new Set();const groups=[];
    for(const g of proposed){const photoIndexes=[...new Set((Array.isArray(g.photoIndexes)?g.photoIndexes:[]).map(Number).filter(i=>byIndex.has(i)&&!used.has(i)))];if(!photoIndexes.length)continue;photoIndexes.forEach(i=>used.add(i));const details=photoIndexes.map(index=>{const source=byIndex.get(index),modelPhoto=(g.photos||[]).find(p=>Number(p.index)===index)||{};return{index,role:["front","back","tag","detail","flaw","other"].includes(modelPhoto.role)?modelPhoto.role:source.role,blurry:modelPhoto.blurry==null?source.blurry:asBool(modelPhoto.blurry),duplicateOf:modelPhoto.duplicateOf!=null&&Number.isInteger(Number(modelPhoto.duplicateOf))?Number(modelPhoto.duplicateOf):source.duplicateOf}});
      const mainCandidate=g.mainPhotoIndex==null?NaN:Number(g.mainPhotoIndex),cleanPhoto=details.find(p=>p.index===mainCandidate&&!p.blurry&&p.duplicateOf==null)||details.find(p=>p.role==="front"&&!p.blurry&&p.duplicateOf==null)||details.find(p=>!p.blurry&&p.duplicateOf==null)||details[0];groups.push({name:clean(g.itemName,60)||`Option ${groups.length+1}`,size:clean(g.size,40)||byIndex.get(photoIndexes[0]).size,color:clean(g.color,40)||byIndex.get(photoIndexes[0]).color,condition:["New","Used","Unknown"].includes(g.condition)?g.condition:byIndex.get(photoIndexes[0]).condition,photoIndexes,mainPhotoIndex:cleanPhoto.index,photoDetails:details});}
    // A malformed model answer must never silently drop a customer's image.
    for(const row of rows)if(!used.has(row.index)){groups.push({name:row.identity||`Option ${groups.length+1}`,size:row.size,color:row.color,condition:row.condition,photoIndexes:[row.index],mainPhotoIndex:row.index,photoDetails:[{index:row.index,role:row.role,blurry:row.blurry,duplicateOf:row.duplicateOf}]});}
    if(groups.length>MAX_OPTIONS)return{ok:false,error:`The photos formed ${groups.length} options, beyond the ${MAX_OPTIONS}-option safe limit.`};
    const options=groups.map(g=>({name:g.name,size:g.size,color:g.color,condition:g.condition,quantity:1,price:null,photoIndexes:g.photoIndexes,mainPhotoIndex:g.mainPhotoIndex,photoDetails:g.photoDetails}));
    const draft=normalizeDraft({title:parsed.title,description:parsed.description,category:parsed.category,condition:options[0]?.condition,options},options.length);
    return{ok:true,draft,analyses:rows,groups:options.map(o=>({name:o.name,photoIndexes:o.photoIndexes,mainPhotoIndex:o.mainPhotoIndex,photoDetails:o.photoDetails})),provider:result.provider,model:result.model,reply:`I grouped ${rows.length} photos into ${options.length} physical-item options, independent of upload order. I tagged each shot, selected a main photo, and flagged blur/duplicates. Review the groups; tell me to move/combine/split photos if needed. This is a private draft only; nothing is posted.`};
  }catch(error){return{ok:false,error:String(error?.message||error).slice(0,240)};}
}
async function suggestVariation({photos,env=process.env,fetchImpl=fetch,generateTextImpl,providerOptions={}}){
  const list=Array.isArray(photos)?photos:[];if(list.length<2||list.length>MAX_PHOTOS)return{ok:false,error:`Send 2 to ${MAX_PHOTOS} photos.`};
  const generator=generateTextImpl||((request,options)=>{const apiKey=env.GEMINI_API_KEY;if(!apiKey)throw new Error("No free model key is configured.");return askGemini({parts:[{text:request.prompt},...(request.images||[]).map(i=>({inlineData:{mimeType:i.mediaType,data:i.base64}}))],apiKey,fetchImpl}).then(text=>({text:JSON.stringify(text),provider:"gemini"}))});
  const analyses=[];
  for(let offset=0;offset<list.length;offset+=MAX_CHUNK_PHOTOS){const chunk=list.slice(offset,offset+MAX_CHUNK_PHOTOS).map((photo,j)=>({...photo,index:offset+j}));const out=await analyzeVariationChunk({photos:chunk,generateTextImpl:generator,providerOptions});if(!out.ok)return{ok:false,error:out.error,failedChunk:Math.floor(offset/MAX_CHUNK_PHOTOS),analyses};analyses.push(...out.analyses);}
  return groupVariationPhotos({analyses,generateTextImpl:generator,providerOptions});
}
async function askGemini({parts,apiKey,fetchImpl}){let lastErr;for(const model of MODELS){try{const res=await fetchImpl(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,{method:"POST",headers:{"Content-Type":"application/json","x-goog-api-key":apiKey},body:JSON.stringify({contents:[{role:"user",parts}],generationConfig:{temperature:0.1,responseMimeType:"application/json"}})});if(!res.ok)throw new Error(`Gemini ${res.status}`);const j=await res.json();const text=j?.candidates?.[0]?.content?.parts?.[0]?.text;return JSON.parse(text);}catch(e){lastErr=e;}}throw lastErr||new Error("Photo reader failed");}
async function editVariation({draft,instruction,env=process.env,fetchImpl=fetch}){const apiKey=env.GEMINI_API_KEY;if(!apiKey)return{ok:false,error:"No reader is set up (GEMINI_API_KEY missing)."};const said=clean(instruction,500);if(!said)return{ok:false,error:"Tell me what to change."};const before=normalizeDraft(draft);const after=normalizeDraft(await askGemini({parts:[{text:EDIT_PROMPT(before,said)}],apiKey,fetchImpl}),before.options.length);return{ok:true,draft:after,reply:"Done. Here is the updated listing. Anything else, or save it?"};}
function toDraftBody(draft,imageUrls){const d=normalizeDraft(draft);return{parent:{title:d.title,description:d.description,condition:d.condition,category:d.category},variations:d.options.map((o,i)=>({name:o.name,price:o.price,quantity:o.quantity,image_urls:Array.isArray(imageUrls?.[i])?imageUrls[i]:imageUrls&&imageUrls[i]?[imageUrls[i]]:[],condition:o.condition||d.condition,attributes:{size:o.size,color:o.color}})),buying:{multiPick:false,bundles:[],lotSwitch:true}};}
module.exports={suggestVariation,analyzeVariationChunk,groupVariationPhotos,editVariation,normalizeDraft,toDraftBody,MAX_PHOTOS,MAX_CHUNK_PHOTOS,MAX_OPTIONS};

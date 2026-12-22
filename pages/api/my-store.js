import { requireOwnerSession } from "../../lib/requireSession";
import { listStock, getStockItem, updateStockItem } from "../../lib/supabaseInventory";
import { createClient } from "@supabase/supabase-js";
const { STORE_URL, tiktokDraftCsv } = require("../../lib/myStore");
const SKU = /^[A-Za-z0-9._-]{1,80}$/;
function db() { if(!process.env.SUPABASE_URL||!process.env.SUPABASE_SERVICE_ROLE_KEY) throw new Error("Store request storage is not configured.");return createClient(process.env.SUPABASE_URL,process.env.SUPABASE_SERVICE_ROLE_KEY); }
export default async function handler(req,res){
  if(req.method!=="GET"&&req.method!=="POST"){res.setHeader("Allow","GET, POST");return res.status(405).json({ok:false,error:"Method not allowed"});}
  const session=await requireOwnerSession(req,res);if(!session)return;
  try{
    if(req.method==="GET"){
      const products=await listStock(session.tenantId);
      if(req.query.format==="tiktok-csv") { const csv=tiktokDraftCsv(products);res.setHeader("Content-Type","text/csv; charset=utf-8");res.setHeader("Content-Disposition","attachment; filename=TikTok-Shop-draft-upload.csv");return res.status(200).send(csv); }
      const client=db();const [requests,promotions]=await Promise.all([client.from("store_change_requests").select("id,request_text,status,created_at").eq("tenant_id",session.tenantId).order("created_at",{ascending:false}).limit(50),client.from("store_promotion_runs").select("id,run_date,kind,sku,status,results,created_at").eq("tenant_id",session.tenantId).order("created_at",{ascending:false}).limit(50)]);
      if(requests.error)throw requests.error;if(promotions.error)throw promotions.error;
      return res.status(200).json({ok:true,items:products.filter(p=>p.status==="active"),drafts:products.filter(p=>p.status==="draft"&&!p.published),requests:requests.data||[],promotions:promotions.data||[],storeUrl:STORE_URL});
    }
    const action=String(req.body?.action||"");
    if(action==="request"){
      const text=String(req.body?.text||"").trim();if(text.length<3||text.length>2000)return res.status(400).json({ok:false,error:"Describe the site change in 3–2,000 characters."});
      const {data,error}=await db().from("store_change_requests").insert({tenant_id:session.tenantId,request_text:text}).select("id,request_text,status,created_at").single();if(error)throw error;
      return res.status(201).json({ok:true,request:data,message:"Saved for Lovable. Nothing was sent to Lovable."});
    }
    if(action!=="update")return res.status(400).json({ok:false,error:"Choose update or request."});
    const sku=String(req.body?.sku||"");if(!SKU.test(sku))return res.status(400).json({ok:false,error:"A valid SKU is required."});
    const current=await getStockItem(session.tenantId,sku);if(!current)return res.status(404).json({ok:false,error:"Store product not found."});
    const input=req.body?.changes||{}, changes={};
    if("published" in input){if(typeof input.published!=="boolean")return res.status(400).json({ok:false,error:"Store visibility must be true or false."});changes.published=input.published;}
    if("featured" in input){if(typeof input.featured!=="boolean")return res.status(400).json({ok:false,error:"Featured must be true or false."});changes.featured=input.featured;}
    if("on_sale" in input){if(typeof input.on_sale!=="boolean")return res.status(400).json({ok:false,error:"On-sale must be true or false."});changes.on_sale=input.on_sale;}
    if("price" in input){const n=Number(input.price);if(!Number.isFinite(n)||n<0)return res.status(400).json({ok:false,error:"Price must be a real number of 0 or more."});changes.price=Math.round(n*100)/100;}
    if("description" in input){if(typeof input.description!=="string"||input.description.length>5000)return res.status(400).json({ok:false,error:"Description must be up to 5,000 characters."});changes.description=input.description.trim();}
    if("image_url" in input||"image_urls" in input){const raw=Array.isArray(input.image_urls)?input.image_urls:(input.image_url?[input.image_url]:[]);if(raw.length>9||raw.some(u=>{try{return new URL(u).protocol!=="https:"}catch{return true}}))return res.status(400).json({ok:false,error:"Use up to 9 valid HTTPS photo URLs."});changes.image_urls=raw;changes.image_url=raw[0]||null;}
    if(!Object.keys(changes).length)return res.status(400).json({ok:false,error:"No supported changes were supplied."});
    const updated=await updateStockItem(session.tenantId,sku,changes,req.body?.updated_at||current.updated_at);if(!updated)return res.status(409).json({ok:false,error:"This product changed while you were editing. Refresh and try again."});
    return res.status(200).json({ok:true,item:updated,message:"Saved to the shared products row. The live store uses status=active and published=true."});
  }catch(error){console.error("[api/my-store]",error?.message||error);return res.status(500).json({ok:false,error:"Store data could not be loaded or saved. Check the store-management migration and Supabase connection."});}
}

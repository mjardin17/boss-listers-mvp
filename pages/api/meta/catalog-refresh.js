import { requireOwnerSession } from '../../../lib/requireSession';
import { listStock } from '../../../lib/supabaseInventory';
const { FacebookConnector }=require('../../../lib/channels/apiConnectors');
const { refreshCatalog }=require('../../../lib/metaCatalogRefresh');
export default async function handler(req,res){
 if(req.method!=='POST'){res.setHeader('Allow','POST');return res.status(405).json({ok:false,error:'Method not allowed'});}
 const owner=await requireOwnerSession(req,res);if(!owner)return;
 try{
  const rows=await listStock(owner.tenantId);const dryRun=req.body?.confirm!=='PUBLISH_LIVE';
  if(!dryRun&&(!process.env.FB_ACCESS_TOKEN||!process.env.FB_PAGE_ID))return res.status(503).json({ok:false,error:'Set FB_ACCESS_TOKEN and FB_PAGE_ID before publishing. The existing catalog connector also requires Meta catalog_management permission and access to the target catalog.'});
  const result=await refreshCatalog(rows,{dryRun,createListing:(product,options)=>new FacebookConnector().createListing(product,options)});
  return res.status(result.ok?200:502).json(result);
 }catch(error){const message=String(error?.message||'Meta catalog refresh failed');return res.status(502).json({ok:false,error:message,requiredPermission:'catalog_management'});}
}

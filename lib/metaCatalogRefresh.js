const { buildMetaFeed } = require('./metaFeed');
const STORE = 'https://jardinsoutpost.pages.dev';
function prepareCatalogRefresh(rows) {
  const products=(rows||[]).filter(p=>p.status==='active'&&p.published===true&&Number(p.quantity)>0);
  const feed=buildMetaFeed(products.map(p=>({...p,available:p.quantity})),{productUrl:p=>`${STORE}/product/${encodeURIComponent(p.slug||p.sku)}`,brand:'Jardins Outpost'});
  return {feed,products:products.filter(p=>!feed.skipped.some(s=>s.sku===p.sku)).map(p=>({title:p.title,description:p.description||'',price:p.price,sku:p.sku,condition:p.condition||'used',images:p.image_url?[p.image_url]:[],url:`${STORE}/product/${encodeURIComponent(p.slug||p.sku)}`}))};
}
async function refreshCatalog(rows,{dryRun=true,createListing}={}) {
 const prepared=prepareCatalogRefresh(rows);
 if(dryRun)return {ok:true,dryRun:true,included:prepared.products.length,skipped:prepared.feed.skipped,feedCsv:prepared.feed.csv,items:prepared.products.map(p=>({sku:p.sku,title:p.title})),message:'Preview only. Nothing was sent to Meta.'};
 if(typeof createListing!=='function')throw new Error('Meta catalog connector is unavailable.');
 const results=[];
 for(const product of prepared.products){try{results.push({sku:product.sku,...await createListing(product,{dryRun:false,confirm:'PUBLISH_LIVE'})});}catch(e){results.push({sku:product.sku,ok:false,error:String(e.message||e)});}}
 return {ok:results.some(r=>r.published),dryRun:false,results,skipped:prepared.feed.skipped,scopeRequirement:'Meta Page access token with catalog_management permission; if the API returns OAuthException (#200), this permission or catalog access is missing.'};
}
module.exports={prepareCatalogRefresh,refreshCatalog};

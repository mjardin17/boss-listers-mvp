const STORE_URL="https://jardinsoutpost.pages.dev";
function csvCell(value){let s=String(value??"").replace(/[\r\n]+/g," ").trim();if(/^[=+\-@]/.test(s))s="'"+s;return /[",]/.test(s)?`"${s.replace(/"/g,'""')}"`:s;}
function tiktokDraftCsv(items){
 const headers=["Product Name","Category","Brand","Description","Seller SKU","Price","Stock","Condition","Main Image URL","Image 2 URL","Image 3 URL","Image 4 URL","Image 5 URL","Product URL"];
 const lines=[headers.join(",")];
 for(const p of (items||[]).filter(x=>x.status==="draft"&&!x.published)){
  const photos=(Array.isArray(p.image_urls)?p.image_urls:[]).filter(Boolean);if(p.image_url&&!photos.includes(p.image_url))photos.unshift(p.image_url);
  const url=p.slug?`${STORE_URL}/product/${encodeURIComponent(p.slug)}`:"";
  lines.push([p.title,p.category||"",p.brand||"",p.description,p.sku,p.price,p.quantity,p.condition,photos[0],photos[1],photos[2],photos[3],photos[4],url].map(csvCell).join(","));
 }
 return lines.join("\r\n")+"\r\n";
}
module.exports={STORE_URL,tiktokDraftCsv,csvCell};

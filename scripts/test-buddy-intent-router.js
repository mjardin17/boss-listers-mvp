const test=require('node:test');const assert=require('node:assert/strict');const {routeIntent}=require('../lib/buddy/intentRouter');const {findBrokenListings,buildBrokenListingRepairs}=require('../lib/buddy/brokenListings');const {snapshotRowsToAlerts,readConnectionKeeperAlerts}=require('../lib/connectionKeeperAlerts');const {loadTsModule}=require('./helpers/load-ts');const buddyBrain=loadTsModule('lib/buddy/brain.ts');
test('plain requests hand off to existing workflow routes and variation asks for photos in chat',()=>{assert.equal(routeIntent('show me all storefronts').path,'/storefronts');assert.equal(routeIntent('sync stock please').path,'/stock');assert.equal(routeIntent('open my drafts').path,'/channels/create-listing');assert.equal(routeIntent('make a product commercial').path,'/storefronts');assert.equal(routeIntent('help with a variation listing').id,'variation');assert.equal(routeIntent('make a listing from a photo').id,'photo_listing');assert.equal(routeIntent('what is waiting in the Lounge?'),null);});
test('publish intent is left for proposal tools and never auto-routed live',()=>{assert.equal(routeIntent('post this on eBay'),null);assert.equal(routeIntent('publish my draft'),null);});

test('broken listing requests route to the deterministic repair flow',()=>{assert.equal(routeIntent('fix my broken listings').id,'broken_listings');assert.equal(routeIntent('show me broken listings').id,'broken_listings');});

test('broken listing scan uses only active inventory fixtures and catches one-cent or photo-less items',()=>{
  const found=findBrokenListings([
    {sku:'A1',title:'One cent listing',price:0.01,status:'active',ebay_listing_id:'123456789012',image_url:'https://img/one.jpg'},
    {sku:'A2',title:'No photos',price:12,status:'active',ebay_listing_id:'123456789013',image_urls:[]},
    {sku:'D1',title:'Draft with no photo',price:0.01,status:'draft',image_url:null},
    {sku:'OK1',title:'Healthy',price:12,status:'active',image_url:'https://img/ok.jpg'},
  ]);
  assert.deepEqual(found.map(x=>x.sku),['A1','A2']);
  assert.equal(found[0].badPrice,true);assert.equal(found[1].noPhotos,true);
});

test('Buddy chat returns repair proposals for fix my broken listings without invoking a model',async()=>{
  const products=[{sku:'LIVE-1',title:'Fixture collectible',price:0.01,status:'active',ebay_listing_id:'123456789014',image_url:'https://img/one.jpg'},{sku:'LIVE-2',title:'Photo-less collectible',price:12,status:'active',ebay_listing_id:'123456789015',image_url:null}];
  const deps={listProducts:async()=>products,listOrders:async()=>[],priceCheck:async()=>({soldCount:2,medianSold:16,source:'inline fixture'})};
  const answer=await buddyBrain.buddyTurn([{role:'user',text:'fix my broken listings'}],{page:'buddy-live',lessons:[],allowPaid:false},deps);
  assert.equal(answer.workflow,'broken_listings');assert.match(answer.reply,/Found 2 active listings/);assert.deepEqual(answer.actions.map(a=>a.type),['set_price','open_listing_photo']);
});

test('repair proposals use verified sold-comp median and defer both fixes until confirmation',async()=>{
  const calls=[];const data=[
    {sku:'A1',title:'One cent listing',price:0.01,status:'active',ebay_listing_id:'123456789012',image_url:'https://img/one.jpg'},
    {sku:'A2',title:'No photos',price:12,status:'active',ebay_listing_id:'123456789013',image_urls:[]},
  ];
  const repair=await buildBrokenListingRepairs(data,async title=>{calls.push(title);return{soldCount:4,medianSold:18.75,source:'inline sold-comp fixture'};});
  assert.equal(repair.broken.length,2);assert.equal(calls.length,1);
  assert.equal(repair.actions[0].type,'set_price');assert.equal(repair.actions[0].to,18.75);assert.equal(repair.actions[0].source,'sold_comp_repair');
  assert.equal(repair.actions[1].type,'open_listing_photo');
  assert.match(repair.actions[0].summary,/only; it does not revise the marketplace listing/);
});

test('missing sold comps never invent a price and photo links require a real listing ID',async()=>{
  const repair=await buildBrokenListingRepairs([
    {sku:'NO-COMP',title:'No comps',price:0.01,status:'active',ebay_listing_id:'123456789012',image_url:'https://img/photo.jpg'},
    {sku:'NO-ID',title:'No listing id',price:4,status:'active',image_url:null},
  ],async()=>({soldCount:0,medianSold:null}));
  assert.equal(repair.actions.length,0);assert.match(repair.summary,/no verified sold comps/);assert.match(repair.summary,/no usable eBay listing ID/);
});

test('connection snapshots expose only recognized non-ok statuses with safe plain steps',()=>{
  const alerts=snapshotRowsToAlerts([
    {id:'payhip',status:'missing_key',checked_at:'2026-12-12T00:00:00Z',detail:'Add PAYHIP_API_KEY and SECRET-NEVER-SHOW in server settings'},
    {id:'ebay',status:'missing_scope',detail:'SECRET-NEVER-SHOW'},
    {id:'stripe',status:'ok',detail:'fine'},
    {id:'unknown',status:'unexpected',detail:'SECRET-NEVER-SHOW'},
  ]);
  assert.equal(alerts.length,2);assert.match(alerts[0].text,/PAYHIP_API_KEY/);assert.match(alerts[1].text,/sell.fulfillment/);assert.equal(JSON.stringify(alerts).includes('SECRET-NEVER-SHOW'),false);
});

test('connection snapshot query uses service-role authorization only on the server helper',async()=>{
  let request;const alerts=await readConnectionKeeperAlerts({SUPABASE_URL:'https://fixture.supabase.co/',SUPABASE_SERVICE_ROLE_KEY:'fixture-secret'},async(url,options)=>{request={url,options};return{ok:true,json:async()=>[{id:'payhip',status:'missing_key'}]};});
  assert.match(request.url,/connection_keeper_status/);assert.equal(request.options.headers.apikey,'fixture-secret');assert.equal(alerts.length,1);assert.equal(JSON.stringify(alerts).includes('fixture-secret'),false);
});

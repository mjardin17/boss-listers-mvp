const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const OUTPUT = path.join(process.cwd(), 'customizer-output');
const FEATURES = ['inventory','storefronts','buddyChat','videoMaker'];
const { normalizeTheme, cssForTheme } = require('./style-studio');
const PRIVATE_DIRS = ['data','.env','.env.local','.env.production'];

function safeSlug(name) { const slug=String(name||'').toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'').slice(0,48); if(!slug) throw new Error('Enter a valid business name.'); return slug; }
function scanCopySafety(files, { privatePaths=[] }={}) {
  const findings=[];
  for(const p of privatePaths) if(PRIVATE_DIRS.some(x=>p===x||p.startsWith(`${x}/`))) findings.push({type:'private-path',path:p});
  for(const [file,content] of Object.entries(files||{})) {
    if(/(^|\/)(\.env(?:\.|$)|data)(\/|$)/i.test(file)) findings.push({type:'private-file',path:file});
    const text=String(content||'');
    if(/(?:sk_live_|rk_live_|whsec_|AKIA[0-9A-Z]{16}|-----BEGIN (?:RSA |EC )?PRIVATE KEY-----)/.test(text)) findings.push({type:'credential',path:file});
    if(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i.test(text)) findings.push({type:'email',path:file});
    if(/(?:\+?1[ .-]?)?\(?\d{3}\)?[ .-]\d{3}[ .-]\d{4}/.test(text)) findings.push({type:'phone',path:file});
  }
  return findings;
}
function escapeHtml(value){return String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
function brandKit(name, themeColors) {
  const clean=String(name||'').trim(); if(!clean) throw new Error('Business name is required.');
  const colors=Array.isArray(themeColors)&&themeColors.length===3?themeColors:['#15324B','#E6A84A','#F6F3EC'];
  const initials=clean.split(/\s+/).slice(0,2).map(x=>escapeHtml(x[0].toUpperCase())).join('');
  const svg=`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256"><rect width="256" height="256" rx="56" fill="${colors[0]}"/><text x="128" y="158" text-anchor="middle" font-family="Arial,sans-serif" font-size="92" font-weight="700" fill="${colors[2]}">${initials}</text></svg>`;
  return {name:clean,colors,logoSvg:svg,iconSvg:svg,slogan:`${clean} — your business, made simpler.`};
}
function salesKit(brand, features) { const names=features.map(x=>({inventory:'inventory tools',storefronts:'storefront management',buddyChat:'Buddy chat',videoMaker:'video creation'}[x]||x)); return {landing:`Meet ${brand.name}. ${brand.slogan} Bring ${names.join(', ')||'your workflow'} together in one place.`,appStore:`${brand.name} helps you manage ${names.join(', ')||'your business'} with less busywork. Connect your accounts during setup.`,demos:[`Tour ${brand.name}: open the dashboard and show ${names[0]||'your workspace'}.`,`A real workflow in ${brand.name}: demonstrate ${names[1]||names[0]||'a key task'} using your own connected account.`,`Getting started with ${brand.name}: show first sign-in setup and explain the trial.`]}; }
function buildCopy({businessName,features=FEATURES,domain='',trialDays=14,stylePreset=null}) {
  const theme=normalizeTheme(stylePreset?.theme||stylePreset?.traits||stylePreset||{},stylePreset?.name||'Custom style');
  const brand=brandKit(businessName,[theme.colors.primary,theme.colors.accent,theme.colors.background]), safeName=escapeHtml(brand.name), selected=FEATURES.filter(x=>features.includes(x));
  const themeCss=cssForTheme(theme);
  const manifest={id:`/${safeSlug(businessName)}/`,name:brand.name,short_name:brand.name.slice(0,12),start_url:'/',display:'standalone',theme_color:brand.colors[0],background_color:brand.colors[2],icons:[{src:'/app-icon.svg',sizes:'any',type:'image/svg+xml',purpose:'any maskable'}]};
  const files={
    'copy.json':JSON.stringify({brand,features:selected,domain:domain||null,themeName:theme.name,theme,trialDays:Number(trialDays)||14,billing:{provider:'stripe',mode:'test',keys:'environment-only'},createdAt:new Date().toISOString()},null,2),
    'theme.json':JSON.stringify(theme,null,2),
    'public/theme.css':`:root{${themeCss};--studio-layout-nav:${theme.layout.nav};--studio-layout-hero:${theme.layout.hero};--studio-layout-grid:${theme.layout.grid}}body{margin:0;padding:var(--studio-space);font:16px/1.55 var(--studio-font-body);background:var(--studio-background);color:var(--studio-text)}h1,h2,h3{font-family:var(--studio-font-heading);color:var(--studio-primary)}nav,.card,.hero{border-radius:var(--studio-card-radius)}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:var(--studio-space)}.badge{background:var(--studio-accent);color:var(--studio-primary)}`,
    'public/manifest.json':JSON.stringify(manifest,null,2),
    'public/app-icon.svg':brand.iconSvg,
    'public/logo.svg':brand.logoSvg,
    'public/sales-kit.json':JSON.stringify(salesKit(brand,selected),null,2),
    'pages/demo.html':'<!doctype html><html><title>Demo mode (sample data)</title><body><h1>Free live demo</h1><p>DEMO ONLY — fictional sample inventory, not real listings:</p><ul><li>Demo Ceramic Vase — $12.00 · Qty 2</li><li>Demo Card Set — $8.00 · Qty 1</li></ul><p>Demo changes are temporary and never connect to a selling site.</p></body></html>',
    'pages/cancel.html':'<!doctype html><html><title>Manage plan</title><body><h1>Cancel or change your plan</h1><p>You can cancel from billing settings at any time.</p><aside>Before you go: pause your plan for one month at no charge. Contact your account owner to apply this single win-back offer.</aside></body></html>',
    'pages/referral.html':'<!doctype html><html><title>Referral</title><body><h1>Invite a friend</h1><p>Use your personal referral link to give a new customer one free month. Referral credit applies only after signup and is not cash.</p></body></html>',
    'pages/setup.html':`<!doctype html><html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Set up ${safeName}</title><body style="font:18px system-ui;max-width:680px;margin:2rem auto;padding:1rem"><h1>Welcome to ${safeName}</h1><p>Connect your own selling accounts to finish setup. Your passwords and access keys belong in the secure account connection flow, never in source files.</p><ol><li>Create your customer account.</li><li>Choose the selling accounts you use.</li><li>Authorize each account on its provider's sign-in page.</li><li>Review the connection status before importing your own inventory.</li></ol><p>No BossListers owner inventory or account data is included in this copy.</p></body></html>`,
    'billing.json':JSON.stringify({provider:'stripe',mode:'test',plans:[{id:'starter',label:'Starter',interval:'month',priceEnv:'CUSTOMIZER_STARTER_PRICE_ID'},{id:'pro',label:'Pro',interval:'month',priceEnv:'CUSTOMIZER_PRO_PRICE_ID'}],trialDays:Number(trialDays)||14,secretKeyEnv:'STRIPE_SECRET_KEY'},null,2),
    'lib/report-error.js':`export async function reportCopyError(message){const token=process.env.CUSTOMIZER_ERROR_REPORT_TOKEN;const endpoint=process.env.CUSTOMIZER_REPORT_URL;if(!token||!endpoint)return false;try{const r=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json','x-copy-report-token':token},body:JSON.stringify({slug:${JSON.stringify(safeSlug(businessName))},message:String(message||'').slice(0,500)})});return r.ok}catch{return false}}`,
    'pages/billing.html':'<!doctype html><html><title>Plans</title><body><h1>Plans (test mode)</h1><p>Starter and Pro monthly subscriptions include the configured free trial. Checkout requires your deployment environment to contain Stripe test keys and price IDs.</p><a href="/referral.html?code=BOSSFRIEND">Referral: give a friend one free month</a></body></html>',
    'pages/index.html':`<!doctype html><html data-nav="${theme.layout.nav}" data-hero="${theme.layout.hero}" data-grid="${theme.layout.grid}"><head><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="theme-color" content="${brand.colors[0]}"><link rel="manifest" href="/manifest.json"><title>${safeName}</title><style>:root{${themeCss}}*{box-sizing:border-box}body{margin:0;padding:var(--studio-space);font:16px/1.55 var(--studio-font-body);background:var(--studio-background);color:var(--studio-text)}h1,h2,h3{font-family:var(--studio-font-heading);color:var(--studio-primary)}nav{display:flex;gap:var(--studio-space);padding:var(--studio-space);background:var(--studio-surface);border-radius:var(--studio-card-radius)}html[data-nav="drawer-nav"] nav{flex-direction:column;align-items:flex-start}main{max-width:1040px;margin:0 auto}.hero{padding:calc(var(--studio-space)*2);background:var(--studio-surface);border-radius:var(--studio-card-radius);margin:var(--studio-space) 0}.grid{${theme.layout.grid==='masonry-grid'?'columns:2;column-gap:var(--studio-space)':theme.layout.grid==='simple-grid'?'display:grid;grid-template-columns:1fr;gap:var(--studio-space)':'display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:var(--studio-space)'}}.card{background:var(--studio-surface);border-radius:var(--studio-card-radius);padding:var(--studio-space);box-shadow:${theme.card.startsWith('soft')?'0 8px 24px rgba(0,0,0,.10)':'none'};${theme.layout.grid==='masonry-grid'?'display:inline-block;width:100%;margin-bottom:var(--studio-space)':''}}.badge{display:${theme.badges==='no-badges'?'none':'inline-block'};padding:4px 9px;border-radius:${theme.badges==='pill-badges'?'999px':'4px'};background:var(--studio-accent);color:var(--studio-primary);font-size:12px}</style></head><body><nav><img src="/logo.svg" width="48" height="48" alt="${safeName} logo"><strong>${safeName}</strong>${theme.layout.nav==='top-nav'?'<span>Home</span><span>Collections</span><span>About</span>':theme.layout.nav==='drawer-nav'?'<span>Menu</span>':''}</nav><main>${theme.layout.hero==='hero'?`<section class="hero"><span class="badge">Featured</span><h1>${safeName}</h1><p>${escapeHtml(brand.slogan)}</p><p>Connect your own accounts to begin. No sample customer inventory is included.</p></section>`:`<section><h1>${safeName}</h1><p>${escapeHtml(brand.slogan)}</p></section>`}<h2>Your workspace</h2><section class="grid">${selected.map(f=>`<article class="card"><span class="badge">Workspace</span><h3>${escapeHtml(f)}</h3><p>Connect your own account and data to get started.</p></article>`).join('')}</section></main></body></html>`,
    'README.txt':'Generated by BossListers App Customizer. Add customer-owned credentials through environment settings only. This output intentionally contains no customer or owner inventory data. Stripe is configured for test mode; complete provider and deployment setup before sale.\n'
  };
  const routeFiles={inventory:'pages/inventory.html',storefronts:'pages/storefronts.html',buddyChat:'pages/buddy-chat.html',videoMaker:'pages/video-maker.html'};
  for(const [feature,route] of Object.entries(routeFiles)) {
    if(selected.includes(feature)) files[route]=`<!doctype html><html><meta name="viewport" content="width=device-width,initial-scale=1"><title>${safeName} · ${feature}</title><body><h1>${safeName} · ${feature}</h1><p>Connect your own account and data to use this feature.</p></body></html>`;
  }
  for(const [file,content] of Object.entries(files)) if(file.startsWith('pages/')&&file.endsWith('.html')) {
    const stylesheet='<link rel="stylesheet" href="/theme.css">';
    files[file]=/<head\b[^>]*>/i.test(content)?content.replace(/<head\b[^>]*>/i,(head)=>`${head}${stylesheet}`):content.replace(/<html\b[^>]*>/i,(html)=>`${html}<head>${stylesheet}</head>`);
  }
  const findings=scanCopySafety(files);
  if(findings.length) throw Object.assign(new Error('Safety scan failed; no copy was written.'),{findings});
  return {slug:safeSlug(businessName),files,findings};
}
function workspaceSafetyFindings(root=process.cwd()) {
  const paths=[];
  for(const name of PRIVATE_DIRS) if(fs.existsSync(path.join(root,name))) paths.push(name);
  return scanCopySafety({}, {privatePaths:paths});
}
function writeCopy(args, options={}) {
  // Build only from the explicit generated-file allowlist below. Never walk or copy the checkout.
  const output=options.outputDir||OUTPUT, built=buildCopy(args);
  fs.mkdirSync(output,{recursive:true});
  let copySlug=built.slug, suffix=2;
  while(fs.existsSync(path.join(output,copySlug))) copySlug=`${built.slug}-${suffix++}`;
  const destination=path.join(output,copySlug);
  if(!destination.startsWith(`${path.resolve(output)}${path.sep}`)) throw new Error('Invalid output path.');
  const config=JSON.parse(built.files['copy.json']);config.copySlug=copySlug;built.files['copy.json']=JSON.stringify(config,null,2);
  const manifest=JSON.parse(built.files['public/manifest.json']);manifest.id=`/${copySlug}/`;built.files['public/manifest.json']=JSON.stringify(manifest,null,2);
  built.files['lib/report-error.js']=built.files['lib/report-error.js'].replace(JSON.stringify(built.slug),JSON.stringify(copySlug));
  fs.mkdirSync(destination,{recursive:true});
  for(const [rel,content] of Object.entries(built.files)){const target=path.join(destination,rel);fs.mkdirSync(path.dirname(target),{recursive:true});fs.writeFileSync(target,content,{flag:'w'});}
  return {slug:copySlug,path:destination,fileCount:Object.keys(built.files).length};
}
module.exports={FEATURES,OUTPUT,safeSlug,scanCopySafety,workspaceSafetyFindings,brandKit,salesKit,buildCopy,writeCopy};

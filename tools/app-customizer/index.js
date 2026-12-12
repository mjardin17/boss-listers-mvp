const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const OUTPUT = path.join(process.cwd(), 'customizer-output');
const FEATURES = ['inventory','storefronts','buddyChat','videoMaker'];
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
function brandKit(name) {
  const clean=String(name||'').trim(); if(!clean) throw new Error('Business name is required.');
  const colors=['#15324B','#E6A84A','#F6F3EC'];
  const initials=clean.split(/\s+/).slice(0,2).map(x=>x[0].toUpperCase()).join('');
  const svg=`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256"><rect width="256" height="256" rx="56" fill="${colors[0]}"/><text x="128" y="158" text-anchor="middle" font-family="Arial,sans-serif" font-size="92" font-weight="700" fill="${colors[2]}">${initials}</text></svg>`;
  return {name:clean,colors,logoSvg:svg,iconSvg:svg,slogan:`${clean} — your business, made simpler.`};
}
function salesKit(brand, features) { const names=features.map(x=>({inventory:'inventory tools',storefronts:'storefront management',buddyChat:'Buddy chat',videoMaker:'video creation'}[x]||x)); return {landing:`Meet ${brand.name}. ${brand.slogan} Bring ${names.join(', ')||'your workflow'} together in one place.`,appStore:`${brand.name} helps you manage ${names.join(', ')||'your business'} with less busywork. Connect your accounts during setup.`,demos:[`Tour ${brand.name}: open the dashboard and show ${names[0]||'your workspace'}.`,`A real workflow in ${brand.name}: demonstrate ${names[1]||names[0]||'a key task'} using your own connected account.`,`Getting started with ${brand.name}: show first sign-in setup and explain the trial.`]}; }
function buildCopy({businessName,features=FEATURES,domain='',trialDays=14}) {
  const brand=brandKit(businessName), safeName=escapeHtml(brand.name), selected=FEATURES.filter(x=>features.includes(x));
  const manifest={id:`/${safeSlug(businessName)}/`,name:brand.name,short_name:brand.name.slice(0,12),start_url:'/',display:'standalone',theme_color:brand.colors[0],background_color:brand.colors[2],icons:[{src:'/app-icon.svg',sizes:'any',type:'image/svg+xml',purpose:'any maskable'}]};
  const files={
    'copy.json':JSON.stringify({brand,features:selected,domain:domain||null,trialDays:Number(trialDays)||14,billing:{provider:'stripe',mode:'test',keys:'environment-only'},createdAt:new Date().toISOString()},null,2),
    'public/manifest.json':JSON.stringify(manifest,null,2),
    'public/app-icon.svg':brand.iconSvg,
    'public/logo.svg':brand.logoSvg,
    'public/sales-kit.json':JSON.stringify(salesKit(brand,selected),null,2),
    'pages/setup.html':`<!doctype html><html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Set up ${safeName}</title><body style="font:18px system-ui;max-width:680px;margin:2rem auto;padding:1rem"><h1>Welcome to ${safeName}</h1><p>Connect your own selling accounts to finish setup. Your passwords and access keys belong in the secure account connection flow, never in source files.</p><ol><li>Create your customer account.</li><li>Choose the selling accounts you use.</li><li>Authorize each account on its provider's sign-in page.</li><li>Review the connection status before importing your own inventory.</li></ol><p>No BossListers owner inventory or account data is included in this copy.</p></body></html>`,
    'billing.json':JSON.stringify({provider:'stripe',mode:'test',plans:[{id:'starter',label:'Starter',interval:'month',priceEnv:'CUSTOMIZER_STARTER_PRICE_ID'},{id:'pro',label:'Pro',interval:'month',priceEnv:'CUSTOMIZER_PRO_PRICE_ID'}],trialDays:Number(trialDays)||14,secretKeyEnv:'STRIPE_SECRET_KEY'},null,2),
    'pages/index.html':`<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="theme-color" content="${brand.colors[0]}"><link rel="manifest" href="/manifest.json"><title>${safeName}</title></head><body style="font:18px system-ui;background:${brand.colors[2]};color:${brand.colors[0]};padding:2rem"><img src="/logo.svg" width="96" alt="${safeName} logo"><h1>${safeName}</h1><p>${escapeHtml(brand.slogan)}</p><p>Sign in to connect your own accounts and begin setup. No sample customer inventory is included.</p><ul>${selected.map(f=>`<li>${f}</li>`).join('')}</ul></body></html>`,
    'README.txt':'Generated by BossListers App Customizer. Add customer-owned credentials through environment settings only. This output intentionally contains no customer or owner inventory data. Stripe is configured for test mode; complete provider and deployment setup before sale.\n'
  };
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
  const root=options.root||process.cwd();
  const workspaceFindings=workspaceSafetyFindings(root);
  if(workspaceFindings.length) throw Object.assign(new Error('Safety scan found private paths in the workspace; remove them before building.'),{findings:workspaceFindings});
  const output=options.outputDir||OUTPUT, built=buildCopy(args); const destination=path.join(output,built.slug);
  if(!destination.startsWith(`${path.resolve(output)}${path.sep}`)) throw new Error('Invalid output path.');
  fs.mkdirSync(destination,{recursive:true});
  for(const [rel,content] of Object.entries(built.files)){const target=path.join(destination,rel);fs.mkdirSync(path.dirname(target),{recursive:true});fs.writeFileSync(target,content,{flag:'w'});}
  return {slug:built.slug,path:destination,fileCount:Object.keys(built.files).length};
}
module.exports={FEATURES,OUTPUT,safeSlug,scanCopySafety,workspaceSafetyFindings,brandKit,salesKit,buildCopy,writeCopy};

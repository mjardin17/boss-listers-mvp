#!/usr/bin/env node
const fs=require('fs'),path=require('path');
const {buildCopy,OUTPUT,safeSlug}=require('./index');
const OPTIONAL_ROUTES=['pages/inventory.html','pages/storefronts.html','pages/buddy-chat.html','pages/video-maker.html'];
function updateCopies(output=OUTPUT){
  if(!fs.existsSync(output))return[];
  const changed=[];
  for(const slug of fs.readdirSync(output)){
    const dir=path.join(output,slug);
    if(!fs.statSync(dir).isDirectory()||slug.startsWith('_'))continue;
    const metaPath=path.join(dir,'copy.json');let old;
    try{old=JSON.parse(fs.readFileSync(metaPath,'utf8'))}catch{continue}
    const businessName=old.brand?.name;
    const stylePreset=old.theme?{name:old.themeName||old.theme.name||'Custom style',theme:old.theme}:null;
    const built=buildCopy({businessName,features:old.features,domain:old.domain,trialDays:old.trialDays,stylePreset});
    const files={...built.files};
    const fresh=JSON.parse(files['copy.json']);
    fresh.createdAt=old.createdAt;fresh.updatedAt=old.updatedAt;
    if(old.copySlug)fresh.copySlug=old.copySlug;
    files['copy.json']=JSON.stringify(fresh,null,2);
    const copySlug=old.copySlug||safeSlug(businessName);
    const manifest=JSON.parse(files['public/manifest.json']);manifest.id=`/${copySlug}/`;files['public/manifest.json']=JSON.stringify(manifest,null,2);
    files['lib/report-error.js']=files['lib/report-error.js'].replace(JSON.stringify(safeSlug(businessName)),JSON.stringify(copySlug));
    let didChange=false;
    for(const rel of OPTIONAL_ROUTES){if(!Object.prototype.hasOwnProperty.call(files,rel)){const obsolete=path.join(dir,rel);if(fs.existsSync(obsolete)){fs.unlinkSync(obsolete);didChange=true}}}
    for(const [rel,text]of Object.entries(files)){
      const target=path.join(dir,rel);let prior=null;
      try{prior=fs.readFileSync(target,'utf8')}catch{}
      if(prior!==text){didChange=true;fs.mkdirSync(path.dirname(target),{recursive:true});fs.writeFileSync(target,text)}
    }
    if(didChange)changed.push(slug);
  }
  return changed;
}
if(require.main===module){const result=updateCopies();console.log(result.length?`Updated copies: ${result.join(', ')}`:'No copies changed.');}
module.exports={updateCopies};

import { lstat, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { resolveDataRoot } from './migration/admission.mjs';
import { exactId, sha } from './review-journey-contract.mjs';

// Saved graphs may be historical/merged; do not describe these as a mounted queue or current repository head.
export function parseSavedReviews(command,args){
  if(command!=='reviews'||!args.includes('--saved'))return undefined;
  const rest=[...args],op=rest.shift(),id=op==='show'?rest.shift():undefined;
  if(!['list','show'].includes(op)||op==='show'&&!exactId(id)||rest.filter(w=>w==='--saved').length!==1||rest.filter(w=>w==='--json').length>1||rest.some(w=>!['--saved','--json'].includes(w)))throw Error('Usage: reviews list --saved | reviews show ID --saved [--json]');
  return {op,id,json:rest.includes('--json')};
}
const directory=async p=>{try{return (await lstat(p)).isDirectory();}catch(e){if(e.code==='ENOENT')return false;throw e;}};
const bounded=async p=>{const stat=await lstat(p);return stat.isFile()&&stat.size<=16*1024*1024?stat:undefined;};
const words=v=>typeof v==='string'&&v.length>0&&v.length<=256&&!/[\p{Cc}\p{Cf}]/u.test(v);
export async function readSavedReviews(root,{op,id,json}){
  const parent=join(resolveDataRoot(root),'client'),base=join(parent,'reviews'); const rows=[];
  if(await directory(parent)&&await directory(base)){
    const entries=await readdir(base,{withFileTypes:true});
    const matched=[];
    for(const entry of entries){
      if(!entry.isDirectory())continue;
      const parts=entry.name.split('+'); const target=parts[0]==='change'&&parts.length===3?parts.join(':'):parts[0]==='pr'&&[4,5].includes(parts.length)?`pr:${parts.length===5?parts[1]+':':''}${parts.slice(-3).join('/')}`:null;
      if(!exactId(target)||id&&target!==id)continue;
      matched.push({folder:join(base,entry.name),target});
    }
    const settled=await Promise.allSettled(matched.map(async({folder,target})=>{
      const files=(await readdir(folder)).filter(file=>/^review-[a-f0-9]{12}\.json$/.test(file));
      const statSettled=await Promise.allSettled(files.map(async file=>{
        const path=join(folder,file),stat=await bounded(path);
        return stat?{path,file,at:stat.mtimeMs}:null;
      }));
      const candidates=[];
      for(const outcome of statSettled){
        if(outcome.status==='rejected')throw outcome.reason;
        if(outcome.value)candidates.push(outcome.value);
      }
      const latest=candidates.sort((a,b)=>b.at-a.at||a.file.localeCompare(b.file))[0];
      if(!latest)return null;
      try{
        const model=JSON.parse(await readFile(latest.path,'utf8')),change=model.change;
        if(model.id!==target||!sha(change?.head)||!latest.file.startsWith(`review-${change.head.slice(0,12)}`)||!words(change.project)||!words(change.title)||!words(change.item))return null;
        const file=join(folder,`files-${change.head.slice(0,12)}.json`);if(!await bounded(file))return null;
        return {id:target,project:change.project,title:change.title,head:change.head,layer:change.item,savedAt:new Date(latest.at).toISOString()};
      }catch{return null;}
    }));
    for(const outcome of settled){
      if(outcome.status==='rejected')throw outcome.reason;
      if(outcome.value)rows.push(outcome.value);
    }
  }
  rows.sort((a,b)=>b.savedAt.localeCompare(a.savedAt)||a.id.localeCompare(b.id));
  if(op==='show'&&rows.length!==1)throw Error('No exact saved review found.');
  const result={source:'saved-local',currentQueue:false,rows};return JSON.stringify(result,null,json?0:2)+'\n';
}

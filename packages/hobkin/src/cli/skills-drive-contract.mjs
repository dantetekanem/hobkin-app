import { isQualifiedResourcePath } from './resource-path.mjs'

export const SKILLS_DRIVE_HELP = `  skills list|search TEXT|show PATH|refresh [--json]  read from the host without opening Skills\n  skills enable PATH --version VERSION|disable PATH --version VERSION [--json]\n  open skills [--skill PATH [--ask]|--close] [--json]  native skill details; toggle is a user confirmation handoff (takes effect on next Pi start/reload), never loading a skill\n`;
const record=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const keys=(v,...k)=>record(v)&&Object.keys(v).length===k.length&&k.every(x=>Object.hasOwn(v,x));
const text=(v,n=4096)=>typeof v==='string'&&v.length>0&&v.length<=n&&!/[\u0000-\u001f\u007f]/.test(v);
const path=v=>text(v,3000)&&isQualifiedResourcePath(v);
const version=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
export function isSkillsDriveAction(v){
 if(!record(v)||v.kind!=='skills-drive')return false;
 if(['open','list','refresh','close'].includes(v.op))return keys(v,'kind','op');
 if(v.op==='search')return keys(v,'kind','op','query')&&text(v.query,512);
 if(['show','open-detail','ask'].includes(v.op))return keys(v,'kind','op','path')&&path(v.path);
 return ['enable','disable'].includes(v.op)&&keys(v,'kind','op','path','version')&&path(v.path)&&version(v.version);
}
export function parseSkillsDrive(command,args){
 if(command!=='skills'&&!(command==='open'&&args[0]==='skills'))return undefined;
 const words=command==='open'?args.slice(1):[...args];
 if(words.length===1&&['help','--help','-h'].includes(words[0]))return {help:true};
 const json=words.at(-1)==='--json';if(json)words.pop();
 const action={kind:'skills-drive',op:command==='open'?'open':words.shift()};
 if(command==='skills'&&!['list','search','show','refresh','enable','disable'].includes(action.op))throw Error(SKILLS_DRIVE_HELP);
 if(command==='open'&&words[0]==='--skill'){words.shift();action.op='open-detail';action.path=words.shift();if(words[0]==='--ask'){words.shift();action.op='ask';}}
 else if(command==='open'&&words[0]==='--close'){words.shift();action.op='close';}
 else if(action.op==='search')action.query=words.shift();
 else if(action.op==='show')action.path=words.shift();
 else if(['enable','disable'].includes(action.op)){action.path=words.shift();if(words.shift()!=='--version')throw Error(SKILLS_DRIVE_HELP);action.version=words.shift();}
 if(words.length||!isSkillsDriveAction(action))throw Error(SKILLS_DRIVE_HELP);
 return {action,json};
}
const string=(v,n)=>typeof v==='string'&&v.length<=n;
function row(v){return keys(v,'path','file','name','description','on','from','package','shadowedBy','commandOnly','problem','version')&&path(v.path)&&string(v.file,4096)&&string(v.name,256)&&string(v.description,2048)&&typeof v.on==='boolean'&&['folder','agents','settings','package'].includes(v.from)&&(v.package===null||keys(v.package,'source','name')&&string(v.package.source,4096)&&string(v.package.name,256))&&(v.shadowedBy===null||string(v.shadowedBy,4096))&&typeof v.commandOnly==='boolean'&&(v.problem===null||string(v.problem,2048))&&version(v.version);}
const skillFile=v=>keys(v,'path','name','description','body','cut')&&path(v.path)&&string(v.name,256)&&string(v.description,2048)&&string(v.body,16384)&&typeof v.cut==='boolean';
export function isSkillsDriveView(v){
 if(!keys(v,'screen','revision','visible','focus','overlay','selection','overlayStack','skillsDrive')||v.screen!=='skills'||!Number.isSafeInteger(v.revision)||v.revision<0||v.visible!==true||v.focus!==null||v.overlay!==null||v.selection!==null||!Array.isArray(v.overlayStack)||v.overlayStack.length)return false;
 return validReceipt(v.skillsDrive);
}
function validReceipt(r){
 return keys(r,'op','query','selected','entries','more','file','status','reloadRequired','persisted','settings','readAt','problems')&&['open','open-detail','list','search','show','refresh','enable','disable','ask','close'].includes(r.op)&&(r.query===null||text(r.query,512))&&(r.selected===null||path(r.selected))&&Array.isArray(r.entries)&&r.entries.length<=100&&r.entries.every(row)&&new Set(r.entries.map(e=>e.path)).size===r.entries.length&&typeof r.more==='boolean'&&(r.file===null||skillFile(r.file))&&['observed','awaiting-user','unsent'].includes(r.status)&&typeof r.reloadRequired==='boolean'&&r.persisted===false&&text(r.settings)&&typeof r.readAt==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(r.readAt)&&r.problems instanceof Array&&r.problems.length<=10&&r.problems.every(p=>string(p,512));
}
export function matchesSkillsDrive(a,v){
 return isSkillsDriveView(v)&&matchesSkillsReceipt(a,v.skillsDrive);
}
export function matchesSkillsReceipt(a,r){
 if(!isSkillsDriveAction(a)||!validReceipt(r))return false;
 if(r.op!==a.op||r.query!==(a.query??null)||r.selected!==(a.path??null))return false;
 if(a.path){if(r.entries.length!==1||r.entries[0].path!==a.path)return false;}
 if(a.op==='enable'||a.op==='disable')return r.status==='awaiting-user'&&r.entries[0].version===a.version&&r.entries[0].on!==(a.op==='enable')&&!r.entries[0].problem&&!r.entries[0].shadowedBy&&r.file===null&&r.reloadRequired;
 if(a.op==='ask')return r.status==='unsent'&&r.file===null&&!r.reloadRequired;
 if(a.op==='show'||a.op==='open-detail')return r.status==='observed'&&r.file?.path===a.path&&r.file.name===r.entries[0].name&&r.file.description===r.entries[0].description&&!r.reloadRequired;
 return r.status==='observed'&&r.file===null&&!r.reloadRequired;
}

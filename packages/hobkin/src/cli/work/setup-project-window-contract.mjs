// Only the currently offered project questions; no general onboarding authority.
const shape=(v,fields)=>v!==null&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===fields.length&&fields.every(k=>Object.hasOwn(v,k));
const path=v=>typeof v==='string'&&v.length<=2048&&/^(?:\/|~(?:\/|$))/.test(v)&&!/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(v);
const base=['kind','question','op'];
export function isSetupProjectAction(a) {
  if(a?.kind!=='setup-project-window'||!['projects-folder','projects'].includes(a.question)) return false;
  if(['focus','cancel'].includes(a.op)) return shape(a,base);
  if(a.question==='projects-folder'&&['stage','suggest'].includes(a.op)) return shape(a,[...base,'path'])&&path(a.path);
  return a.question==='projects'&&a.op==='pick'&&shape(a,[...base,'path','on'])&&path(a.path)&&a.path.startsWith('/')&&typeof a.on==='boolean';
}
export function isSetupProjectView(v) {
  return shape(v,['screen','revision','visible','focus','overlay','selection','overlayStack','setupProject'])&&v.screen==='setup'&&Number.isSafeInteger(v.revision)&&v.revision>=0&&v.visible===true&&v.focus===null&&v.overlay==='setup'&&v.selection===null&&Array.isArray(v.overlayStack)&&v.overlayStack.length===1&&v.overlayStack[0]==='setup'&&isSetupProjectAction(v.setupProject);
}
export const matchesSetupProjectView=(action,v)=>isSetupProjectAction(action)&&isSetupProjectView(v)&&Object.keys(action).every(k=>v.setupProject[k]===action[k])&&Object.keys(action).length===Object.keys(v.setupProject).length;
export function parseSetupProjectArgs(args) {
  const invalid=()=>{throw Error('Use open setup --projects-folder [--stage PATH | --suggest PATH | --cancel] or open setup --projects [--pick PATH on|off | --cancel].');};
  const words=[...args]; const json=words.at(-1)==='--json'; if(json)words.pop();
  const question=words.shift()?.slice(2), flag=words.shift();
  if(!['--projects-folder','--projects'].includes(args[0]))invalid();
  const action={kind:'setup-project-window',question,op:flag===undefined?'focus':flag.slice(2)};
  if(flag!==undefined&&!['--stage','--suggest','--pick','--cancel'].includes(flag))invalid();
  if(['stage','suggest','pick'].includes(action.op))action.path=words.shift();
  if(action.op==='pick'){const word=words.shift();if(!['on','off'].includes(word))invalid();action.on=word==='on';}
  if(words.length||!isSetupProjectAction(action)||new TextEncoder().encode(JSON.stringify({v:1,action})).byteLength>4096)invalid();
  return {action,json};
}

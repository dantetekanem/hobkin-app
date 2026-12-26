import { exact, version } from './voice-settings-contract.mjs';

const bases = ['light','dark','system','northern-lights'];
const id = value => typeof value === 'string' && /^[0-9a-f]{8}$/.test(value);
const words = (value,max) => typeof value === 'string' && value.length<=max && !!value.trim() && !/[\x00-\x1f\x7f]/.test(value);
const name = value => words(value,60) && value === value.trim().replace(/\s+/g,' ');
export const THEMES_SETTINGS_HELP = 'themes list | request TEXT | preview ID --version VERSION | use ID --version VERSION | rename ID NAME --version VERSION | remove ID --version VERSION | base light|dark|system|northern-lights --version VERSION | restore ID --version VERSION';
export function isThemesAction(a) {
  switch (a?.kind) {
    case 'themes-list': return exact(a,['kind']);
    case 'themes-request': return exact(a,['kind','text']) && words(a.text,800);
    case 'themes-preview': case 'themes-use': case 'themes-remove': return exact(a,['kind','id','version']) && id(a.id) && version(a.version);
    case 'themes-rename': return exact(a,['kind','id','name','version']) && id(a.id) && name(a.name) && version(a.version);
    case 'themes-base': return exact(a,['kind','base','version']) && bases.includes(a.base) && version(a.version);
    case 'themes-restore': return exact(a,['kind','id','version']) && id(a.id) && version(a.version);
    default: return false;
  }
}
export function parseThemesArgs(args) {
  const [verb,...rest] = args;
  const kind = `themes-${verb}`;
  let a;
  if (verb==='list' && !rest.length) a={kind};
  else if (verb==='request' && rest.length===1) a={kind,text:rest[0]};
  else if (['preview','use','remove'].includes(verb) && rest.length===3 && rest[1]==='--version') a={kind,id:rest[0],version:rest[2]};
  else if (verb==='rename' && rest.length===4 && rest[2]==='--version') a={kind,id:rest[0],name:rest[1],version:rest[3]};
  else if (verb==='base' && rest.length===3 && rest[1]==='--version') a={kind,base:rest[0],version:rest[2]};
  else if (verb==='restore' && rest.length===3 && rest[1]==='--version') a={kind,id:rest[0],version:rest[2]};
  if (!isThemesAction(a)) throw Error(THEMES_SETTINGS_HELP);
  return a;
}
function isList(r) {
  if (!exact(r,['current','version','restore','choices','limit']) || !['custom',...bases].includes(r.current) || !version(r.version) || r.limit!==12 || !(r.restore===null||id(r.restore)) || !Array.isArray(r.choices) || r.choices.length>12) return false;
  const seen=new Set(); let on=0;
  for (const c of r.choices) {
    if (!exact(c,['id','title','version','on','visible']) || !id(c.id) || seen.has(c.id) || !words(c.title,200) || !version(c.version) || typeof c.on!=='boolean' || typeof c.visible!=='boolean' || (c.on && (r.current!=='custom' || c.id!==r.restore)) || (c.visible && r.current!=='custom')) return false;
    seen.add(c.id); if(c.on) on++;
  }
  return on<=1 && (r.restore===null||seen.has(r.restore));
}
export function isThemesReceipt(r) {
  if (!r || typeof r!=='object' || Array.isArray(r)) return false;
  const {status,result,...a}=r;
  if (!isThemesAction(a) || !['applied','pending','stale','unavailable'].includes(status)) return false;
  if (status==='applied') {
    if (a.kind==='themes-list') return Object.hasOwn(r,'result') && isList(result);
    if (a.kind==='themes-base') return exact(result,['current']) && result.current===a.base;
    if (a.kind==='themes-use') return exact(result,['current','id']) && result.current==='custom' && result.id===a.id;
    if (a.kind==='themes-restore') return exact(result,['current','id']) && result.current==='custom' && result.id===a.id;
    if (a.kind==='themes-rename') return exact(result,['id','name']) && result.id===a.id && result.name===a.name;
    if (a.kind==='themes-remove') return exact(result,['id','removed']) && result.id===a.id && result.removed===true;
    return false;
  }
  if (status==='pending' && ['themes-preview','themes-request'].includes(a.kind) && Object.hasOwn(r,'result')) return exact(result,['handoff']) && result.handoff===true;
  return !Object.hasOwn(r,'result');
}
export function matchesThemesReceipt(a,r) {
  return isThemesAction(a) && isThemesReceipt(r) && Object.keys(a).every(k=>a[k]===r[k]);
}

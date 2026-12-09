import { exact, version } from './voice-settings-contract.mjs';

const BUILT_INS = ['round','ears','antenna','sprout','none'];
export const PET_MOODS = ['idle','hello','listening','thinking','searching','working','focused','happy','celebrating','love','wink','surprised','confused','sad','grumpy','error','dizzy','sleepy'];
const custom = ref => typeof ref === 'string' && /^custom:[a-z][a-z0-9-]{0,39}$/.test(ref);
const ref = value => BUILT_INS.includes(value) || custom(value);
const text = value => typeof value === 'string' && value.length <= 800 && !!value.trim() && !/[\x00-\x1f\x7f]/.test(value);
export const PETS_SETTINGS_HELP = 'pets list | use REF --version VERSION | remove REF --version VERSION | preview REF MOOD --version VERSION | request TEXT';
export function isPetsAction(a) {
  switch (a?.kind) {
    case 'pets-list': return exact(a,['kind']);
    case 'pets-use': return exact(a,['kind','ref','version']) && ref(a.ref) && version(a.version);
    case 'pets-remove': return exact(a,['kind','ref','version']) && custom(a.ref) && version(a.version);
    case 'pets-preview': return exact(a,['kind','ref','version','mood']) && ref(a.ref) && version(a.version) && PET_MOODS.includes(a.mood);
    case 'pets-request': return exact(a,['kind','text']) && text(a.text);
    default: return false;
  }
}
export function parsePetsArgs(args) {
  const [verb,...rest] = args;
  let a = {kind:`pets-${verb}`};
  if (verb === 'list' && !rest.length) a = {kind:'pets-list'};
  else if (verb === 'request' && rest.length === 1) a = {kind:'pets-request',text:rest[0]};
  else if (['use','remove'].includes(verb) && rest.length === 3 && rest[1] === '--version') a = {kind:`pets-${verb}`,ref:rest[0],version:rest[2]};
  else if (verb === 'preview' && rest.length === 4 && rest[2] === '--version') a = {kind:'pets-preview',ref:rest[0],mood:rest[1],version:rest[3]};
  else throw Error(PETS_SETTINGS_HELP);
  if (!isPetsAction(a)) throw Error(PETS_SETTINGS_HELP);
  return a;
}
function isList(result) {
  if (!exact(result,['current','choices','limit']) || result.limit!==32 || !ref(result.current) || !Array.isArray(result.choices) || result.choices.length<5 || result.choices.length>37) return false;
  const refs = [];
  for (const c of result.choices) {
    if (!exact(c,['ref','name','source','version']) || !ref(c.ref) || !version(c.version) || typeof c.name!=='string' || !c.name.trim() || c.name.length>40 || c.source!==(custom(c.ref)?'saved':c.ref==='none'?'none':'built-in') || refs.includes(c.ref)) return false;
    refs.push(c.ref);
  }
  return BUILT_INS.every(k=>refs.includes(k)) && refs.includes(result.current);
}
export function isPetsReceipt(r) {
  if (!r || typeof r!=='object' || Array.isArray(r)) return false;
  const {status,result,...a}=r;
  if (!isPetsAction(a) || !['applied','pending','stale','unavailable'].includes(status)) return false;
  if (status==='applied') {
    if (a.kind==='pets-preview') return exact(result,['previewOnly']) && result.previewOnly===true;
    if (a.kind==='pets-list') return Object.hasOwn(r,'result') && isList(result);
    if (a.kind==='pets-use') return exact(result,['current']) && result.current===a.ref;
    if (a.kind==='pets-remove') return exact(result,['current']) && ref(result.current) && result.current!==a.ref;
    return false;
  }
  if (status==='pending' && a.kind==='pets-request' && Object.hasOwn(r,'result')) return exact(result,['handoff']) && result.handoff===true;
  return !Object.hasOwn(r,'result');
}
export function matchesPetsReceipt(a,r) {
  return isPetsAction(a) && isPetsReceipt(r) && Object.keys(a).every(k=>a[k]===r[k]);
}

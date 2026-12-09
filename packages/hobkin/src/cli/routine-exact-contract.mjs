const exact=(v,keys)=>v!==null&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const id=v=>typeof v==='string'&&/^[a-z0-9][a-z0-9._-]{0,79}$/.test(v);
const ref=v=>typeof v==='string'&&/^[a-f0-9-]{36}$/.test(v);
const key=v=>typeof v==='string'&&/^[A-Za-z0-9._:+-]{1,220}$/.test(v);
const discover=['marks','warm-disclosure'];
const pick=['pick-mark','expand-warm','collapse-warm'];
export const ROUTINE_EXACT_HELP='routines marks|warm-disclosure ID [--json] (discover mounted references) | routines pick-mark|expand-warm|collapse-warm ID REF [--json] (use a fresh reference)';
export function isRoutineExactAction(v){return exact(v,discover.includes(v?.op)?['kind','op','id']:['kind','op','id','ref'])&&v.kind==='routine-exact'&&id(v.id)&&(discover.includes(v.op)||pick.includes(v.op)&&ref(v.ref));}
export function parseRoutineExactArgs(args){const words=[...args],json=words.at(-1)==='--json';if(json)words.pop(); const action={kind:'routine-exact',op:words[0],id:words[1],...(words.length===3?{ref:words[2]}:{})};if(words.length<2||words.length>3||!isRoutineExactAction(action))throw Error(`Usage: hobkin ${ROUTINE_EXACT_HELP}`);return {action,json};}
function mark(v){return exact(v,['ref','key','type'])&&ref(v.ref)&&key(v.key)&&['sky','timeline'].includes(v.type);}
function receipt(v){if(!id(v?.id))return false;switch(v.op){case 'marks':return exact(v,['id','op','marks'])&&Array.isArray(v.marks)&&v.marks.length>0&&v.marks.length<=120&&v.marks.every(mark)&&new Set(v.marks.map(m=>m.ref)).size===v.marks.length;case 'warm-disclosure':case 'expand-warm':case 'collapse-warm':return exact(v,['id','op','ref','open'])&&ref(v.ref)&&typeof v.open==='boolean'&&(v.op==='warm-disclosure'||v.open===(v.op==='expand-warm'));case 'pick-mark':return exact(v,['id','op','ref','key','type'])&&mark({ref:v.ref,key:v.key,type:v.type});default:return false;}}
export function isRoutineExactView(v){return exact(v,['screen','revision','visible','focus','overlay','selection','overlayStack','routineExact'])&&v.screen==='routines'&&Number.isSafeInteger(v.revision)&&v.revision>=0&&v.visible===true&&v.focus===null&&v.overlay===null&&v.selection===null&&Array.isArray(v.overlayStack)&&!v.overlayStack.length&&receipt(v.routineExact);}
export function matchesRoutineExact(action,v){return isRoutineExactAction(action)&&isRoutineExactView(v)&&v.routineExact.id===action.id&&v.routineExact.op===action.op&&(!('ref'in action)||action.ref===v.routineExact.ref);}

export const SETUP_SUGGESTIONS_HELP = 'open setup --step routines [--more | --next | --previous | --done | --card ID@VERSION [--focus | --keep | --drop | --cancel | --edit [--cadence TEXT] [--exclusions TEXT] [--answer TEXT]]] or open setup --step first-run|usage|tour (human handoff only)';
const shape=(v,required,optional=[])=>v!==null&&typeof v==='object'&&!Array.isArray(v)&&required.every(k=>Object.hasOwn(v,k))&&Object.keys(v).every(k=>required.includes(k)||optional.includes(k));
const key=v=>typeof v==='string'&&v.length<=160&&/^[\w.-]+@[1-9]\d*$/.test(v);
const text=(v,max=600)=>typeof v==='string'&&v.length<=max&&!/[\p{Cf}\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(v);
const base=['kind','step','op'];
export function isSetupSuggestionsAction(a){
  if(a?.kind!=='setup-suggestions-window')return false;
  if(['first-run','usage','tour'].includes(a.step))return a.op==='inspect'&&shape(a,base);
  if(a.step!=='routines')return false;
  if(['inspect','more','next','previous','done'].includes(a.op))return shape(a,base);
  if(!key(a.card))return false;
  if(['focus','keep','drop','cancel'].includes(a.op))return shape(a,[...base,'card']);
  return a.op==='edit'&&shape(a,[...base,'card'],['cadence','exclusions','answer'])&&('cadence' in a||'exclusions' in a||'answer' in a)&&(!('cadence' in a)||text(a.cadence)&&a.cadence.trim().length>0)&&(!('exclusions' in a)||text(a.exclusions))&&(!('answer' in a)||text(a.answer));
}
const cardRecord=c=>shape(c,['key','title','mark','cadence','exclusions'])&&key(c.key)&&text(c.title,1000)&&['kept','dropped',null].includes(c.mark)&&text(c.cadence,2000)&&text(c.exclusions,2000);
const routinesOps=['inspect','more','next','previous','done','focus','keep','drop','cancel','edit'];
function isReceipt(r){
  if(!r||!['routines','first-run','usage','tour'].includes(r.step))return false;
  if(r.step!=='routines')return shape(r,['step','op','status'])&&r.op==='inspect'&&r.status==='awaiting-human';
  if(!shape(r,['step','op','status','goal','cards'],['card','answerEdited'])||!routinesOps.includes(r.op)||!['code','project','business','life','job'].includes(r.goal)||!Array.isArray(r.cards)||r.cards.length>80||!r.cards.every(cardRecord)||new Set(r.cards.map(c=>c.key)).size!==r.cards.length)return false;
  const cardOp=['focus','keep','drop','cancel','edit'].includes(r.op);
  if(cardOp!==Object.hasOwn(r,'card')||(cardOp&&!r.cards.some(c=>c.key===r.card)))return false;
  if(Object.hasOwn(r,'answerEdited')&&(r.op!=='edit'||r.answerEdited!==true))return false;
  if(r.op==='done')return r.status==='awaiting-human';
  if(r.op==='focus')return r.status==='focused';
  if(r.op==='keep')return r.status==='refused'||r.status==='draft'&&r.cards.some(c=>c.key===r.card&&c.mark==='kept');
  if(r.op==='drop')return r.status==='draft'&&r.cards.some(c=>c.key===r.card&&c.mark==='dropped');
  if(['edit','cancel'].includes(r.op))return r.status==='draft';
  return r.status==='inspected';
}
export function isSetupSuggestionsView(v){return shape(v,['screen','revision','visible','focus','overlay','selection','overlayStack','setupSuggestions'])&&v.screen==='setup'&&Number.isSafeInteger(v.revision)&&v.revision>=0&&v.visible===true&&v.focus===null&&v.overlay==='setup'&&v.selection===null&&Array.isArray(v.overlayStack)&&v.overlayStack.length===1&&v.overlayStack[0]==='setup'&&isReceipt(v.setupSuggestions);}
export function matchesSetupSuggestionsView(a,v){
  if(!isSetupSuggestionsAction(a)||!isSetupSuggestionsView(v))return false;
  const r=v.setupSuggestions;
  if(r.step!==a.step||r.op!==a.op||r.card!==a.card)return false;
  if(a.op!=='edit')return true;
  const found=r.cards.find(c=>c.key===a.card);
  return !!found&&(!Object.hasOwn(a,'cadence')||found.cadence===a.cadence.trim())&&(!Object.hasOwn(a,'exclusions')||found.exclusions===a.exclusions.trim())&&Object.hasOwn(a,'answer')===Object.hasOwn(r,'answerEdited');
}
export function parseSetupSuggestionsArgs(args){
  if(args[0]!=='--step'||!['routines','first-run','usage','tour'].includes(args[1]))return undefined;
  const words=[...args];const json=words.at(-1)==='--json';if(json)words.pop();
  words.shift();const step=words.shift();const flag=words.shift();const invalid=()=>{throw Error(SETUP_SUGGESTIONS_HELP);};
  const action={kind:'setup-suggestions-window',step,op:'inspect'};
  if(flag==='--card'){
    action.card=words.shift();const op=words.shift()??'--focus';
    if(!['--focus','--keep','--drop','--cancel','--edit'].includes(op))invalid();action.op=op.slice(2);
    if(action.op==='edit')while(words.length){const field=words.shift();if(!['--cadence','--exclusions','--answer'].includes(field)||Object.hasOwn(action,field.slice(2))||!words.length)invalid();action[field.slice(2)]=words.shift();}
  }else if(flag!==undefined){if(!['--more','--next','--previous','--done'].includes(flag))invalid();action.op=flag.slice(2);}
  if(words.length||!isSetupSuggestionsAction(action)||new TextEncoder().encode(JSON.stringify({v:1,action})).byteLength>4096)invalid();return {action,json};
}

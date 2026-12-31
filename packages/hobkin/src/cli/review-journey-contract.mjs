const words = v => typeof v==='string' && v.length>0 && v.length<=512 && !/[\p{Cc}\p{Cf}]/u.test(v);
export const exactId = v => words(v) && /^(?:change:[a-z0-9][a-z0-9-]{0,63}:[A-Za-z0-9][A-Za-z0-9._-]{0,63}|pr:(?:(?!github:)[a-z][a-z0-9-]{0,31}:)?[a-z0-9][a-z0-9._-]{0,99}\/[a-z0-9][a-z0-9._-]{0,99}\/[1-9][0-9]{0,8})$/.test(v)&&(!v.startsWith('pr:')||!v.includes('..'));
export const sha=v=>typeof v==='string'&&/^[a-f0-9]{40}$/.test(v);
const layerOf=id=>id.startsWith('change:')?id.split(':')[2]:`#${id.split('/').at(-1)}`;
const prRepo=id=>id.slice(id.lastIndexOf(':')+1,id.lastIndexOf('/'));
const layerOps=['layer-next','layer-prev','layer-select'];
const sourceKeys=['fromId','fromHead','fromLayer'];
const sourceMatches=(a,b)=>a.fromId===b.id&&a.fromHead===b.head&&a.fromLayer===b.layer;
const orders=['easiest','priority','newest','oldest','smallest'];
const record=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const keys=(v,required,optional=[])=>record(v)&&required.every(k=>Object.hasOwn(v,k))&&Object.keys(v).every(k=>required.includes(k)||optional.includes(k));
export const REVIEW_JOURNEY_HELP='  reviews list [--project P] [--order easiest|priority|newest|oldest|smallest] | reviews show ID  live host queue; does not open Change Review or change its order\n  reviews list|show [ID] --saved  saved local rows only; not the live queue\n  open review ID --repo REPO --head SHA [--layer ITEM]  opens only prepared review at exact head\n  reviews story-start|story-next ID --repo REPO --head SHA [--layer ITEM]  use the offered native story; no review is prepared\n  reviews layer-next|layer-prev|layer-select ID --repo REPO --head SHA --layer ITEM --from-id ID --from-head SHA --from-layer ITEM  navigate only the mounted prepared stack\n';
export function isReviewJourneyAction(v){
  if(!record(v)||v.kind!=='review-journey')return false;
  if(v.op==='list')return keys(v,['kind','op'],['project','order'])&&(!Object.hasOwn(v,'project')||words(v.project))&&(!Object.hasOwn(v,'order')||orders.includes(v.order));
  if(v.op==='show')return keys(v,['kind','op','id'])&&exactId(v.id);
  if(layerOps.includes(v.op))return keys(v,['kind','op','id','repo','head','layer',...sourceKeys])&&exactId(v.id)&&v.id.startsWith('change:')&&exactId(v.fromId)&&v.fromId!==v.id&&(!v.fromId.startsWith('change:')||v.id.split(':')[1]===v.fromId.split(':')[1])&&words(v.repo)&&(!v.fromId.startsWith('pr:')||v.repo===prRepo(v.fromId))&&sha(v.head)&&sha(v.fromHead)&&v.layer===layerOf(v.id)&&v.fromLayer===layerOf(v.fromId);
  return ['open','story-start','story-next'].includes(v.op)&&keys(v,['kind','op','id','repo','head'],['layer'])&&exactId(v.id)&&words(v.repo)&&sha(v.head)&&(!Object.hasOwn(v,'layer')||v.layer===layerOf(v.id));
}
export function parseReviewJourneyArgs(command,args){
  const open=command==='open'&&args[0]==='review';if(!open&&command!=='reviews')return;
  if(args.length===1&&!open&&['help','--help','-h'].includes(args[0])||open&&args.length===2&&['help','--help','-h'].includes(args[1]))return {help:true};
  const [op,...rest]=args;if(!open&&op==='open')throw Error(REVIEW_JOURNEY_HELP);const action={kind:'review-journey',op:open?'open':op};let json=false;
  if(action.op!=='list')action.id=rest.shift();
  while(rest.length){const flag=rest.shift();if(flag==='--json'&&!json){json=true;continue;}
    const field=({'--from-id':'fromId','--from-head':'fromHead','--from-layer':'fromLayer'})[flag]??flag?.slice(2);if(!['project','order','head','repo','layer',...sourceKeys].includes(field)||flag!==`--${field.replace(/[A-Z]/g,c=>'-'+c.toLowerCase())}`||Object.hasOwn(action,field))throw Error(REVIEW_JOURNEY_HELP);
    const value=rest.shift();action[field]=value;
  }
  if(!isReviewJourneyAction(action))throw Error(REVIEW_JOURNEY_HELP);return {action,json};
}
function row(v){return keys(v,['id','repo','head','title','state','standing','kind','layer','stack','project','position'],['pr'])&&exactId(v.id)&&words(v.repo)&&(v.head===null||sha(v.head))&&words(v.title)&&['idle','preparing','ready','failed'].includes(v.state)&&['requested','ready','reviewing','waits','merging','failed'].includes(v.standing)&&(v.standing!=='requested'||v.state==='idle'&&v.kind==='pull')&&['change','pull'].includes(v.kind)&&words(v.project)&&v.layer===layerOf(v.id)&&(v.position===null||Number.isSafeInteger(v.position)&&v.position>0)&&(v.stack===null||words(v.stack))&&(!Object.hasOwn(v,'pr')||words(v.pr));}
/** A queue lookup is never evidence of a visible window. */
export function matchesReviewQueue(a,r){
  if(!keys(r,['op','source','order','rows'],['project'])||r.source!=='host-queue'||r.op!==a.op||!orders.includes(r.order)||!Array.isArray(r.rows)||!r.rows.every(row))return false;
  if(a.op==='show')return !Object.hasOwn(r,'project')&&r.rows.length===1&&r.rows[0].id===a.id;
  return a.op==='list'&&r.order===(a.order??'easiest')&&r.project===a.project&&(!a.project||r.rows.every(item=>item.project===a.project));
}
export function isReviewJourneyView(v){
  if(!keys(v,['screen','revision','visible','focus','overlay','selection','overlayStack','reviewJourney'])||v.visible!==true||v.focus!==null||v.overlay!==null||v.selection!==null||!Array.isArray(v.overlayStack)||v.overlayStack.length||!Number.isSafeInteger(v.revision)||v.revision<0)return false;
  const r=v.reviewJourney;if(!keys(r,['op','source','order','rows'],['project','from'])||!orders.includes(r.order)||!Array.isArray(r.rows)||!r.rows.every(row))return false;
  if(layerOps.includes(r.op))return v.screen==='review'&&r.source==='mounted-reader'&&r.rows.length===1&&!Object.hasOwn(r,'project')&&row(r.from)&&r.from.stack!==null&&r.from.project===r.rows[0].project&&r.rows[0].project===r.rows[0].id.split(':')[1]&&r.from.repo===r.rows[0].repo&&(!r.from.id.startsWith('pr:')||r.from.repo===prRepo(r.from.id))&&r.rows[0].kind==='change'&&r.rows[0].id.startsWith('change:')&&r.from.kind===(r.from.id.startsWith('pr:')?'pull':'change')&&r.from.stack===r.rows[0].stack&&r.from.position!==null&&r.rows[0].position!==null&&r.from.position!==r.rows[0].position&&(r.op==='layer-select'||(r.op==='layer-next'?r.rows[0].position>r.from.position:r.rows[0].position<r.from.position));
  if(Object.hasOwn(r,'from'))return false;
  return ['open','story-start','story-next'].includes(r.op)&&v.screen==='review'&&r.source==='mounted-reader'&&r.rows.length===1&&!Object.hasOwn(r,'project');
}
export function matchesReviewJourney(a,v){
  if(!isReviewJourneyView(v))return false;
  const r=v.reviewJourney;
  if(a.op!==r.op)return false;
  if(layerOps.includes(a.op)&&(!sourceMatches(a,r.from)||r.from.repo!==a.repo||r.from.state!=='ready'))return false;
  const row=r.rows[0];
  return row.id===a.id&&row.repo===a.repo&&row.head===a.head&&row.state==='ready'&&(!a.layer||row.layer===a.layer);
}

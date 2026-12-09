import {filePath} from './file-window-contract.mjs';
const record = value => !!value && typeof value === 'object' && !Array.isArray(value);
const shape = (value, keys) => record(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value,key));
const text = (value,max=1000) => typeof value === 'string' && value.length <= max && !/[\x00-\x08\x0b-\x1f\x7f-\x9f\p{Cf}\p{Zl}\p{Zp}]/u.test(value);
const identifier = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:/+@-]{0,255}$/.test(value);
export function isActionWindowAction(value) {
  if (!record(value) || value.kind !== 'actions-window') return false;
  if(value.op==='local-test')return identifier(value.id)&&(shape(value,['kind','op','id'])||shape(value,['kind','op','id','part'])&&['refresh','back','guide-1','guide-2'].includes(value.part));
  if(value.op==='link')return shape(value,['kind','op','id','ordinal'])&&identifier(value.id)&&Number.isInteger(value.ordinal)&&value.ordinal>=1&&value.ordinal<=32;
  return value.op === 'list' ? shape(value,['kind','op']) : ['show','open','discuss','review'].includes(value.op) && shape(value,['kind','op','id']) && identifier(value.id);
}
export function isActionWindowRow(value) {
  return shape(value,['id','kind','source','target','status','title','from','question','detail','references','review','links','choices','typed','dismiss','localTest','discuss']) && identifier(value.id) && identifier(value.target) && ['routine','work','yours','approval','merge','pickup','question'].includes(value.kind) && ['decision','learning','proposal'].includes(value.source) && value.status === 'waiting' && text(value.title) && text(value.from) && text(value.question,16000) && text(value.detail,16000) && record(value.references) && Object.keys(value.references).every(key=>['kind','id','slug','item','head','file','review'].includes(key)&&text(value.references[key],1024)) && typeof value.review==='boolean' && Array.isArray(value.links)&&value.links.length<=32&&value.links.every(link=>shape(link,['label','url'])&&text(link.label)&&text(link.url,2048)&&/^https?:\/\//i.test(link.url)) && Array.isArray(value.choices) && value.choices.length <= 32 && value.choices.every(choice => shape(choice,['label','value']) && text(choice.label) && text(choice.value,256)) && ['typed','dismiss','localTest','discuss'].every(key => typeof value[key] === 'boolean');
}
function preview(value) {
  if(shape(value,['status']))return value.status==='closed'||value.status==='unavailable';
  return shape(value,['status','repo','head','candidate','dirty','guides','focusedGuide'])&&value.status==='ready'&&(value.repo===null||filePath(value.repo))&&(value.head===null||/^[0-9a-f]{7,64}$/.test(value.head))&&(value.candidate===null||/^[0-9a-f]{7,64}$/.test(value.candidate))&&(value.dirty===null||typeof value.dirty==='boolean')&&Array.isArray(value.guides)&&value.guides.length===2&&value.guides.every(guide=>shape(guide,['label','path'])&&text(guide.label,128)&&(guide.path===null||filePath(guide.path)))&&(value.focusedGuide===null||[1,2].includes(value.focusedGuide)&&value.guides[value.focusedGuide-1].path!==null);
}
export function isActionWindowView(value) {
  if(!shape(value,['screen','revision','visible','focus','overlay','overlayStack','selection','actionItems'])||value.screen!=='actions'||!Number.isSafeInteger(value.revision)||value.revision<0||value.visible!==true||value.focus!==null||value.overlay!==null||!Array.isArray(value.overlayStack)||value.overlayStack.length||value.selection!==null)return false;
  const receipt=value.actionItems;
  return record(receipt)&&['list','show','open','discuss','local-test','review','link'].includes(receipt.op)&&(receipt.op==='local-test'?shape(receipt,['op','rows','preview'])&&preview(receipt.preview):receipt.op==='review'?shape(receipt,['op','rows','handoff'])&&shape(receipt.handoff,['status','kind'])&&receipt.handoff.status==='human-handoff'&&receipt.handoff.kind==='review':receipt.op==='link'?shape(receipt,['op','rows','handoff'])&&shape(receipt.handoff,['status','kind','ordinal'])&&receipt.handoff.status==='human-handoff'&&receipt.handoff.kind==='link'&&Number.isInteger(receipt.handoff.ordinal)&&receipt.handoff.ordinal>=1&&receipt.handoff.ordinal<=32:shape(receipt,['op','rows']))&&Array.isArray(receipt.rows)&&receipt.rows.length<=256&&receipt.rows.every(isActionWindowRow)&&new Set(receipt.rows.map(row=>row.id)).size===receipt.rows.length&&(receipt.op==='list'||receipt.rows.length===1);
}
export function matchesActionWindow(action,view) {
  if(!isActionWindowAction(action)||!isActionWindowView(view)||action.op!==view.actionItems.op||(action.op!=='list'&&action.id!==view.actionItems.rows[0].id))return false;
  if(action.op==='review')return view.actionItems.rows[0].review&&!!view.actionItems.rows[0].references.review;
  if(action.op==='link')return view.actionItems.handoff.ordinal===action.ordinal&&view.actionItems.rows[0].links.length>=action.ordinal;
  if(action.op==='local-test') {
    const {rows,preview:p}=view.actionItems;
    if(!rows[0].localTest)return false;
    if(action.part==='back')return p.status==='closed';
    if(action.part==='guide-1'||action.part==='guide-2')return p.status==='ready'&&p.focusedGuide===Number(action.part.at(-1));
    return p.status==='unavailable'||p.status==='ready'&&p.focusedGuide===null;
  }
  return true;
}
export function parseActionWindow(command,args) {
  const words = [...args]; let json = false;
  if (words.at(-1) === '--json') { words.pop(); json = true; }
  if (words.length === 1 && ['help','--help','-h'].includes(words[0])) return {help:true};
  let op = words.shift();
  if (command === 'open') {
    if (op !== 'actions' || words.shift() !== '--item') throw Error('Use open actions --item ID [--part local-test].');
    op = 'open';
  }
  const id = words.shift();
  if (op === 'open' && words.length >= 2 && words[0] === '--part' && words[1] === 'local-test') { words.splice(0,2); op = 'local-test'; }
  let part,ordinal;
  if(op==='link'&&words.length===1&&/^[1-9][0-9]?$/.test(words[0]))ordinal=Number(words.shift());
  if(op==='local-test') {
    if(words.length===1&&['--refresh','--back'].includes(words[0]))part=words.shift().slice(2);
    else if(words.length===2&&words[0]==='--guide'&&['1','2'].includes(words[1])){words.shift();part=`guide-${words.shift()}`;}
  }
  const action = {kind:'actions-window',op,...(id === undefined ? {} : {id}),...(part===undefined?{}:{part}),...(ordinal===undefined?{}:{ordinal})};
  if (words.length || !isActionWindowAction(action)) throw Error('Use actions list|show ID|discuss ID|review ID|link ID ORDINAL|local-test ID [--refresh|--back|--guide 1|2] or open actions --item ID. Decisions and dismissals require native confirmation.');
  return {action,json};
}

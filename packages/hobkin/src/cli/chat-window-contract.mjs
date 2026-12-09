import { isExperimentStartAction, isExperimentReceipt, matchesExperimentReceipt } from './experiment-start-contract.mjs';
import { isReportWindowId } from './report-window-contract.mjs';
const HANDLE = /^(?:main:main|durable:[a-f0-9]{8}|job:[A-Za-z0-9][A-Za-z0-9._:-]{0,127})$/;
const ID = /^(?:local:\d+|[A-Za-z0-9][A-Za-z0-9._:-]{0,127})$/;
const COMMAND = /^\/[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const ops = new Set(['draft-show','draft-list','draft-set','draft-append','draft-keep','draft-restore','draft-delete','open-prompt','commands','complete','command-cancel','command-handoff','detach-image','detach-quote','detach-context','attach-image','quote-selection','selection','attach-context','transcript-show','transcript-fold','transcript-handoff','pet-handoff','take-back','interrupt-send','stop-handoff','experiment-handoff']);
const turnHandoffs = new Set(['take-back','interrupt-send','stop-handoff']);
const turnValue = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,195}$/.test(value);
const noField = new Set(['draft-show','draft-list','draft-keep','open-prompt','commands','command-cancel','attach-image','selection','pet-handoff']);
const IDs = new Set(['draft-restore','draft-delete','detach-image','detach-quote','quote-selection','transcript-handoff']);
const names = new Set(['complete','command-handoff']);
const texts = new Set(['draft-set','draft-append']);
const keys = (v,...fields) => v !== null && typeof v === 'object' && !Array.isArray(v) && fields.length === Object.keys(v).length && fields.every(key => Object.hasOwn(v,key));
const matches = (regex,value) => typeof value === 'string' && regex.test(value);
const id = value => matches(ID,value);
const contextId = value => id(value) || isReportWindowId(value);
const bounded = (value,max) => Array.isArray(value) && value.length <= max;
const unique = values => new Set(values).size === values.length;
const printableDraft = value => typeof value === 'string' && value.length <= 3000 && !/[\u0000-\u0008\u000B-\u001F\u007F-\u009F\p{Cf}]/u.test(value);
export const chatTarget = value => matches(HANDLE,value);
export const chatCommand = value => matches(COMMAND,value);
export function isChatWindowAction(a) {
  if (!a || a.kind !== 'chat-window' || !chatTarget(a.target) || !ops.has(a.op)) return false;
  if (a.op === 'experiment-handoff') return isExperimentStartAction(a);
  const base = ['kind','op','target'];
  if (turnHandoffs.has(a.op)) return keys(a,...base,'run','generation') && turnValue(a.run) && turnValue(a.generation);
  if (a.op==='transcript-show') return keys(a,...base) || keys(a,...base,'since') && id(a.since);
  if (a.op==='pet-handoff' && a.target!=='main:main') return false;
  if (noField.has(a.op)) return keys(a,...base);
  if (a.op==='transcript-fold') return keys(a,...base,'id','expanded') && id(a.id) && typeof a.expanded==='boolean';
  if (IDs.has(a.op)) return keys(a,...base,'id') && id(a.id);
  if (names.has(a.op)) return keys(a,...base,'name') && chatCommand(a.name);
  if (texts.has(a.op)) return keys(a,...base,'text') && printableDraft(a.text) && (a.op !== 'draft-append' || a.text.length > 0);
  return ['attach-context','detach-context'].includes(a.op) && keys(a,...base,'id','contextKind') && contextId(a.id) && ['report','routine','item'].includes(a.contextKind);
}
const listOfIds = (v,max) => bounded(v,max) && v.every(id) && unique(v);
const stateOk = s => keys(s,'hasText','writable','editor','slashVisible','images','quotes','kept','context','problemPresent') && ['hasText','writable','editor','slashVisible','problemPresent'].every(key=>typeof s[key]==='boolean') && bounded(s.images,64) && s.images.every(row=>keys(row,'id','pending') && id(row.id) && typeof row.pending==='boolean') && unique(s.images.map(row=>row.id)) && listOfIds(s.quotes,6) && listOfIds(s.kept,50) && (s.context===null || keys(s.context,'kind','id') && ['report','routine','item'].includes(s.context.kind) && contextId(s.context.id));
const transcriptRows = v => bounded(v,128) && v.every(row=>keys(row,'id','controls')&&id(row.id)&&bounded(row.controls,64)&&row.controls.every(c=>keys(c,'ref','kind','expanded')&&id(c.ref)&&['fold','copy','gloss','link','inline','pet-use','pet-replace','memory-see','memory-undo'].includes(c.kind)&&(c.kind==='fold'?typeof c.expanded==='boolean':c.expanded===null))&&unique(row.controls.map(c=>c.ref)))&&unique(v.map(row=>row.id));
const commandRows = v => bounded(v,512) && v.every(row=>keys(row,'name','source','count') && chatCommand(row.name) && ['hobkin','pi','claude','antigravity'].includes(row.source) && Number.isSafeInteger(row.count) && row.count>=0) && unique(v.map(row=>row.name));
export function isChatWindowView(v) {
  if (!keys(v,'screen','revision','visible','focus','overlay','selection','chat') || v.screen!=='chat' || !Number.isSafeInteger(v.revision) || v.revision<0 || v.visible!==true || v.focus!==null || !['dialog','menu',null].includes(v.overlay) || v.selection!==null) return false;
  const r=v.chat;
  if (!r || !keys(r,'op','target','state','commands','handoff','chosen','transcript',...(turnHandoffs.has(r.op)?['noEffect']:r.op==='experiment-handoff'?['noEffect','experiment']:[])) || !ops.has(r.op) || !chatTarget(r.target) || !stateOk(r.state) || !(r.commands===null || commandRows(r.commands)) || !(r.transcript===null || transcriptRows(r.transcript)) || !(r.handoff===null || ['execute-in-composer','choose-image','choose-delete','copy-in-window','gloss-in-window','link-in-window','inline-in-window','pet-use-in-window','pet-replace-in-window','memory-see-in-window','memory-undo-in-window','pet-in-window','take-back-in-composer','interrupt-in-composer','stop-in-composer','start-in-window'].includes(r.handoff)) || !(r.chosen===null || contextId(r.chosen) || chatCommand(r.chosen))) return false;
  if(v.overlay !== (r.state.editor?'dialog':r.state.slashVisible?'menu':null) || r.state.editor&&r.state.slashVisible)return false;
  if(r.op.startsWith('transcript-') !== (r.transcript!==null)) return false;
  if(r.op==='experiment-handoff') return r.target.startsWith('durable:') && r.noEffect===true && r.state.writable && !r.state.editor && !r.state.slashVisible && r.handoff==='start-in-window' && r.commands===null && r.chosen===null && isExperimentReceipt(r.experiment);
  if(turnHandoffs.has(r.op)) return r.noEffect===true && !r.state.editor && !r.state.slashVisible && r.state.writable && r.chosen===null && r.handoff===({'take-back':'take-back-in-composer','interrupt-send':'interrupt-in-composer','stop-handoff':'stop-in-composer'})[r.op];
  if(r.op==='transcript-handoff') return ['copy-in-window','gloss-in-window','link-in-window','inline-in-window','pet-use-in-window','pet-replace-in-window','memory-see-in-window','memory-undo-in-window'].includes(r.handoff);
  if(r.op==='pet-handoff')return r.target==='main:main'&&r.handoff==='pet-in-window'&&r.chosen===null&&!r.state.editor&&!r.state.slashVisible;
  if ((r.op==='commands') !== (r.commands!==null)) return false;
  if (r.op==='command-handoff') return r.handoff==='execute-in-composer' && chatCommand(r.chosen);
  if (r.op==='attach-image') return r.handoff==='choose-image' && r.chosen===null;
  if (r.op==='draft-delete') return r.handoff==='choose-delete' && r.state.editor && !r.state.writable;
  return r.handoff===null;
}
export function matchesChatWindow(a,v) {
  if(!isChatWindowAction(a) || !isChatWindowView(v)) return false;
  const r=v.chat,s=r.state;
  if(r.target!==a.target || r.op!==a.op || (a.op==='selection' ? !id(r.chosen) : r.chosen!==(a.id??a.name??null))) return false;
  if(a.op==='experiment-handoff')return matchesExperimentReceipt(a,r.experiment);
  if(a.op==='transcript-fold'&&!r.transcript?.some(row=>row.controls.some(c=>c.ref===a.id&&c.kind==='fold'&&c.expanded===a.expanded)))return false;
  if(a.op==='transcript-handoff'&&!r.transcript?.some(row=>row.controls.some(c=>c.ref===a.id&&r.handoff===`${c.kind}-in-window`)))return false;
  if(a.op==='draft-set'&&s.hasText!==Boolean(a.text)||a.op==='draft-append'&&!s.hasText)return false;
  if(a.op==='open-prompt' && !s.editor) return false;
  if(a.op==='detach-image' && s.images.some(row=>row.id===a.id) || a.op==='detach-quote' && s.quotes.includes(a.id) || a.op==='detach-context' && s.context?.id===a.id && s.context.kind===a.contextKind) return false;
  if(a.op==='attach-context' && (s.context?.id!==a.id||s.context.kind!==a.contextKind)) return false;
  if(a.op==='draft-keep' && (s.hasText || s.images.length)) return false;
  if(a.op==='draft-restore' && s.kept.includes(a.id)) return false;
  return true;
}
export const CHAT_HELP = `  chat draft show|list --to HANDLE  observe metadata only, never private draft text
  chat draft set|append --to HANDLE --text TEXT  edit the exact visible unsent composer
  chat draft keep|restore ID|delete ID --to HANDLE  manage the main prompt's retained drafts; delete is human-mediated for retained drafts
  open prompt --to HANDLE  open the exact native prompt editor without sending
  chat commands --target HANDLE  list the current native slash command names, sources and counts
  chat complete|command-handoff NAME --target HANDLE  complete a displayed slash row or leave execution to the user
  chat command-cancel --target HANDLE  close the exact native slash list without pressing Escape on the conversation
  chat detach image|quote ID --to HANDLE | chat detach report|routine|item ID --to HANDLE
  chat attach report|routine|item ID --to main:main  attach the exact currently shown source (does not send)
  chat take-back|interrupt-send|stop-handoff --to HANDLE --run ID --generation GENERATION
    Identify the exact visible native control; no queue, draft, or run effect. Take-back edits the whole native queue with Alt+Up; interrupt-send is Control+Enter in a ready composer.
  chat show [--since MESSAGE_ID] --to HANDLE  inspect the visible stored transcript identities and reviewed controls (no words)
  chat transcript-fold REF open|close --to HANDLE  open or close the exact native fold
  chat transcript-handoff REF --to HANDLE  point out an exact visible copy, gloss, link, inline offer, generated-pet confirmation or public memory See/Undo; human-only (memory controls are focused, not pressed)
  chat pet-handoff --to main:main  point out the visible chat pet; human-only
  chat selection --to HANDLE | chat quote-selection REF --to HANDLE  inspect the exact native selection ID, then add its text as an unsent quote
  chat attach image --to HANDLE  handoff at the exact visible native attachment picker; no upload by CLI
  Use main:main, durable:ID or job:ID exactly as in agents list. No send, shell execution or slash execution is available here.\n`;
export function parseChatWindow(command,args) {
  let w=[...args], action={kind:'chat-window'}, json=false;
  const invalid=()=>{throw Error('Invalid chat window operation. Run hobkin chat --help.')};
  if(w.length===1 && ['--help','-h','help'].includes(w[0])) return {help:true};
  if(command==='open') action.op='open-prompt';
  else {
    const op=w.shift();
    if(op==='show') action.op='transcript-show';
    else if(op==='transcript-fold'){action.op=op;action.id=w.shift();const expanded=w.shift();if(!['open','close'].includes(expanded))invalid();action.expanded=expanded==='open';}
    else if(op==='transcript-handoff'){action.op=op;action.id=w.shift();}
    else if(op==='draft') {action.op=`draft-${w.shift()}`; if(IDs.has(action.op)) action.id=w.shift();}
    else if(op==='detach'){const type=w.shift(); if(['image','quote'].includes(type))action.op=`detach-${type}`;else {action.op='detach-context';action.contextKind=type} action.id=w.shift();}
    else if(op==='attach') {const type=w.shift(); if(type==='image') action.op='attach-image'; else {action.op='attach-context';action.contextKind=type;action.id=w.shift();}}
    else if(op==='quote-selection'){action.op=op;action.id=w.shift();}
    else {action.op=op; if(names.has(op))action.name=w.shift();}
  }
  while(w.length){const flag=w.shift();if(flag==='--json'&&!json)json=true;else if((flag==='--to'||flag==='--target')&&action.target===undefined)action.target=w.shift();else if(flag==='--run'&&turnHandoffs.has(action.op)&&action.run===undefined)action.run=w.shift();else if(flag==='--generation'&&turnHandoffs.has(action.op)&&action.generation===undefined)action.generation=w.shift();else if(flag==='--since'&&action.op==='transcript-show'&&action.since===undefined)action.since=w.shift();else if(flag==='--text'&&action.text===undefined)action.text=w.shift();else invalid()}
  if(!isChatWindowAction(action)||Buffer.byteLength(JSON.stringify({v:1,action}))>4096)invalid();
  return {action,json};
}

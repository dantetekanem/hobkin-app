import { exactId, sha } from './review-journey-contract.mjs';

const fields={
  'notes-list':[], 'notes-show':['revision','note'], 'notes-add':['revision','intent','text'],
  'notes-edit':['revision','note','intent','text'], 'notes-remove':['revision','note'],
  'notes-draft':['revision','intent','text'], 'notes-cancel':['revision'],
  'notes-reopen':['revision'], 'notes-save':['revision'], 'notes-ask':['revision','text'],
  'notes-discuss':['revision'], 'notes-agent':[],
};
const common=['kind','op','id','repo','head','layer'];
const word=v=>typeof v==='string'&&v.length>0&&v.length<=512&&!/[\p{Cc}\p{Cf}]/u.test(v);
const text=v=>typeof v==='string'&&v.trim().length>0&&v.length<=2000&&!/[\x00-\x08\x0b-\x1f\x7f]/.test(v);
const revision=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const intent=v=>['comment','question'].includes(v);
const shape=(v,required,optional=[])=>v!==null&&typeof v==='object'&&!Array.isArray(v)&&required.every(k=>Object.hasOwn(v,k))&&Object.keys(v).every(k=>required.includes(k)||optional.includes(k));
const check={revision,note:word,intent,text};
export const NOTES_HELP='reviews notes list|show|add|edit|remove|draft|cancel|reopen|save ID --repo REPO --head SHA --layer ITEM [--revision REV --note NOTE --intent comment|question --text TEXT]\nreviews discuss ID ... --revision REV | reviews ask ID ... --revision REV --text TEXT | reviews notes agent ID ...\n  Read first for the exact observed target and revision. Note writes are local, not publication; ask/discuss requires a guarded recipient.';
export function isNotesAction(a){
  return Object.hasOwn(fields,a?.op)&&shape(a,[...common,...fields[a.op]])&&a.kind==='review-detail'&&exactId(a.id)&&word(a.repo)&&sha(a.head)&&a.layer===(a.id.startsWith('change:')?a.id.split(':')[2]:`#${a.id.split('/').at(-1)}`)&&fields[a.op].every(k=>check[k](a[k]))&&new TextEncoder().encode(JSON.stringify(a)).byteLength<=4096;
}
export function parseNotesArgs(command,args){
  if(!['notes','discuss','ask'].includes(command))return;
  const words=[...args];
  const op=`notes-${command==='notes'?words.shift():command}`;
  if(!Object.hasOwn(fields,op))throw Error(NOTES_HELP);
  const a={kind:'review-detail',op,id:words.shift()};let json=false;
  while(words.length){const flag=words.shift();if(flag==='--json'&&!json){json=true;continue;}
    const field=flag?.slice(2); if(!flag?.startsWith('--')||!['repo','head','layer',...fields[op]].includes(field)||Object.hasOwn(a,field))throw Error(NOTES_HELP);
    const value=words.shift();if(value===undefined)throw Error(NOTES_HELP);a[field]=value;
  }
  if(!isNotesAction(a))throw Error(NOTES_HELP);return {action:a,json};
}
const line=v=>Number.isSafeInteger(v)&&v>0;
const target=v=>shape(v,['kind'])&&v.kind==='step'||shape(v,['kind','node'])&&v.kind==='node'&&word(v.node)||shape(v,['kind','wire'])&&v.kind==='wire'&&word(v.wire)||shape(v,['kind','fileId','side','startLine','endLine','hash'])&&v.kind==='lines'&&word(v.fileId)&&['added','deleted'].includes(v.side)&&line(v.startLine)&&line(v.endLine)&&v.startLine<=v.endLine&&revision(v.hash);
const place=v=>shape(v,['step','target'])&&word(v.step)&&target(v.target);
const binding=v=>shape(v,['id','layer','head','snapshot','step','target'])&&exactId(v.id)&&word(v.layer)&&sha(v.head)&&word(v.snapshot)&&word(v.step)&&target(v.target);
const note=v=>shape(v,['id','step','target','intent','text','author','at'],['sent'])&&word(v.id)&&word(v.step)&&target(v.target)&&intent(v.intent)&&typeof v.text==='string'&&['user','hobkin'].includes(v.author)&&Number.isFinite(v.at)&&(!Object.hasOwn(v,'sent')||Number.isFinite(v.sent));
export function matchesNotes(a,v){
  const r=v?.reviewDetail,s=r?.state;
  if(!isNotesAction(a)||!isNotesAction(r?.action)||!Object.keys(a).every(k=>a[k]===r.action[k])||v.screen!=='review'||v.selection!==a.id||v.visible!==true||!shape(s,['revision','target','notes','draft','editor','agent','discussion','shown'])||!revision(s.revision)||!(s.target===null||place(s.target))||!Array.isArray(s.notes)||!s.notes.every(note)||!(s.draft===null||shape(s.draft,['intent','text'],['editing','binding'])&&(!Object.hasOwn(s.draft,'binding')||binding(s.draft.binding))&&intent(s.draft.intent)&&typeof s.draft.text==='string'&&(!Object.hasOwn(s.draft,'editing')||word(s.draft.editing)))||!(s.editor===null||shape(s.editor,['step','target'],['editing','ask'])&&word(s.editor.step)&&target(s.editor.target))||!shape(s.agent,['open','busy','recipient','pending'])||typeof s.agent.open!=='boolean'||typeof s.agent.busy!=='boolean'||!(s.agent.recipient===null||word(s.agent.recipient))||!Array.isArray(s.agent.pending)||!s.agent.pending.every(p=>shape(p,['key','state'])&&word(p.key)&&['sending','queued','taken','failed'].includes(p.state))||!['none','requested','admitted','declined','failed'].includes(s.discussion)||!(s.shown===null||word(s.shown)))return false;
  switch(a.op){
    case 'notes-add':return s.notes.some(n=>n.author==='user'&&n.sent==null&&n.intent===a.intent&&n.text===a.text.trim())&&s.revision!==a.revision;
    case 'notes-edit':return s.notes.some(n=>n.id===a.note&&n.author==='user'&&n.sent==null&&n.intent===a.intent&&n.text===a.text.trim());
    case 'notes-remove':return !s.notes.some(n=>n.id===a.note)&&s.revision!==a.revision;
    case 'notes-show':return s.shown===a.note;
    case 'notes-draft':return s.draft?.intent===a.intent&&s.draft.text===a.text&&s.editor!==null;
    case 'notes-reopen':return s.draft!==null&&s.editor!==null;
    case 'notes-cancel':return s.editor===null;
    case 'notes-save':return s.draft===null&&s.editor===null;
    case 'notes-discuss':case 'notes-ask':return s.discussion!=='none';
    default:return s.discussion==='none';
  }
}

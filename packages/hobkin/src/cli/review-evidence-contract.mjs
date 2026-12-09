import { isProofId } from './proof/window-contract.mjs';
import { exactId, sha } from './review-journey-contract.mjs';
const parts=['steps','description','overview','risks','evidence','checks','metrics','author','tests','source','shortcuts'];
const proofParts=['run','graph','math'];
const safe = v=>typeof v==='string'&&v.length>0&&v.length<=512&&!/[\p{Cc}\p{Cf}]/u.test(v);
const exact=(v,keys)=>v!==null&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const base=['kind','id','repo','head','layer','op'];
export function isEvidenceAction(a){
 if(!a||a.kind!=='review-detail'||!exactId(a.id)||!safe(a.repo)||!safe(a.layer)||!sha(a.head)||a.layer!==(a.id.startsWith('change:')?a.id.split(':')[2]:`#${a.id.split('/').at(-1)}`))return false;
 if(a.op==='evidence-read')return exact(a,[...base,'part'])&&parts.includes(a.part);
 if(a.op==='evidence-open'||a.op==='evidence-close')return exact(a,[...base,'part'])&&['steps','description'].includes(a.part);
 if(a.op==='proof-open')return exact(a,[...base,'run','part','failure'])&&isProofId(a.run)&&proofParts.includes(a.part)&&(a.failure===null||a.part!=='run'&&Number.isSafeInteger(a.failure)&&a.failure>0);
 if(['proof-next','proof-previous','proof-next-failure','proof-previous-failure','proof-full','proof-repeat','proof-close','proof-read'].includes(a.op))return exact(a,[...base,'run'])&&isProofId(a.run);
 if(a.op==='proof-search')return exact(a,[...base,'run','query'])&&isProofId(a.run)&&typeof a.query==='string'&&a.query.length<=512&&!/[\p{Cc}\p{Cf}]/u.test(a.query);
 return false;
}
export const EVIDENCE_USAGE='reviews show ID --part steps|description|overview|risks|evidence|checks|metrics|author|tests|source|shortcuts; reviews evidence open|close ID steps|description; open review ID --proof RUN [--part run|graph|math] [--failure N]; reviews proof read|next|previous|next-failure|previous-failure|search|full|repeat|close ID RUN [QUERY]; repeat only focuses the native Run again control (explicit CLI: hobkin proof again RUN); each requires --repo PROJECT --head SHA --layer ITEM [--json]';
export function parseEvidenceArgs(command,args){
 const words=[...args];const verb=words.shift();let action={kind:'review-detail'}, json=false;
 const fail=()=>{throw Error(EVIDENCE_USAGE);};
 if(command==='reviews'&&verb==='show'&&words.includes('--part')){action.op='evidence-read';action.id=words.shift();}
 else if(command==='reviews'&&verb==='evidence'){action.op='evidence-'+words.shift();action.id=words.shift();action.part=words.shift();}
 else if(command==='reviews'&&verb==='proof'){action.op='proof-'+words.shift();action.id=words.shift();action.run=words.shift();if(action.op==='proof-search')action.query=words.shift();}
 else if(command==='open'&&verb==='review'&&words.includes('--proof')){action.op='proof-open';action.id=words.shift();}
 else return undefined;
 const flags=new Set();
 while(words.length){const flag=words.shift();if(flags.has(flag))fail();flags.add(flag);if(flag==='--json'){json=true;continue;}const key=flag==='--proof'?'run':flag.slice(2);if(!['--repo','--head','--layer','--part','--proof','--failure'].includes(flag)||Object.hasOwn(action,key))fail();const value=words.shift();if(value===undefined||value.startsWith('--'))fail();action[key]=flag==='--failure'&&/^\d+$/.test(value)?Number(value):value;}
 if(action.op==='proof-open'){action.part??='run';action.failure??=null;}
 if(!isEvidenceAction(action))fail();return {action,json};
}
const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
function evidenceData(part,data){
 switch(part){
  case 'steps':return exact(data,['open','current','steps'])&&typeof data.open==='boolean'&&(data.current===null||safe(data.current))&&Array.isArray(data.steps)&&data.steps.every(step=>object(step)&&safe(step.id));
  case 'description':return exact(data,['open','written'])&&typeof data.open==='boolean'&&(data.written===null||typeof data.written==='string');
  case 'overview':return exact(data,['change','summary','questions'])&&object(data.change)&&(data.summary===null||typeof data.summary==='string')&&object(data.questions);
  case 'risks':return exact(data,['badge','units','recorded'])&&object(data.badge)&&Array.isArray(data.units)&&(data.recorded===null||object(data.recorded));
  case 'evidence':return exact(data,['lines','models'])&&Array.isArray(data.lines)&&data.lines.every(line=>object(line)&&typeof line.text==='string'&&['ok','bad','warn','live','quiet'].includes(line.tone))&&Array.isArray(data.models);
  case 'checks':return exact(data,['merge','ci','models','comparison'])&&(data.merge===null||object(data.merge))&&(data.ci===null||object(data.ci))&&Array.isArray(data.models)&&(data.comparison===null||typeof data.comparison==='string');
  case 'metrics':return object(data)&&typeof data.state==='string';
  case 'author':case 'shortcuts':return data===null||typeof data==='string';
  case 'tests':return Array.isArray(data)&&data.every(test=>exact(test,['id','title','status','covers','supports','anchors','ranIn'])&&safe(test.id)&&typeof test.title==='string'&&(test.status===null||['passed','failed','not-run','proves-change','proven','unproven'].includes(test.status))&&[test.covers,test.supports].every(ids=>ids===null||Array.isArray(ids)&&ids.every(safe))&&Array.isArray(test.anchors)&&(test.ranIn===null||object(test.ranIn)));
  case 'source':return exact(data,['files','paths'])&&Array.isArray(data.files)&&(data.paths===null||Array.isArray(data.paths));
  default:return false;
 }
}
export function matchesEvidence(action,view){
 const r=view?.reviewDetail;
 if(!isEvidenceAction(action)||!isEvidenceAction(r?.action)||!Object.keys(action).every(key=>action[key]===r.action[key])||!r.state||view.selection!==action.id||view.visible!==true||!Number.isSafeInteger(view.revision))return false;
 if(action.op==='proof-full')return view.screen==='proof'&&exact(r.state,['run','part','failure','status'])&&r.state.run===action.run&&proofParts.includes(r.state.part)&&(r.state.failure===null||Number.isSafeInteger(r.state.failure)&&r.state.failure>0)&&r.state.status==='requested';
 if(view.screen!=='review')return false;
 if(action.op==='evidence-read')return exact(r.state,['part','data'])&&r.state.part===action.part&&evidenceData(action.part,r.state.data);
 if(action.op==='evidence-open'||action.op==='evidence-close')return exact(r.state,['part','open'])&&r.state.part===action.part&&r.state.open===(action.op==='evidence-open');
 const state=r.state;
 if(!exact(state,['run','part','failure','status',...(action.op==='proof-search'?['query']:action.op==='proof-repeat'?['command']:[])])||!isProofId(state.run)||!proofParts.includes(state.part)||(state.failure!==null&&(!Number.isSafeInteger(state.failure)||state.failure<1)))return false;
 if(action.op==='proof-repeat')return state.run===action.run&&state.status==='human-handoff'&&state.command===`hobkin proof again ${action.run}`;
 if(action.op==='proof-close'?state.status!=='closed':!['recorded','checking'].includes(state.status))return false;
 if(['proof-next','proof-previous'].includes(action.op)?state.run===action.run:state.run!==action.run)return false;
 if(action.op==='proof-open')return state.part===action.part&&(action.failure===null||state.failure===action.failure);
 if(action.op==='proof-search')return state.part==='graph'&&state.query===action.query;
 if(['proof-next-failure','proof-previous-failure'].includes(action.op))return state.part!=='run'&&state.failure!==null;
 return true;
}
export const isEvidenceView=view=>matchesEvidence(view?.reviewDetail?.action,view);

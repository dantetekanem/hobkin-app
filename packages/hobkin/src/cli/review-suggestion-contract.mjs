import { exactId, sha } from './review-journey-contract.mjs';
import { repoWord } from './review-verdict-focus-contract.mjs';
const shape=(v,keys)=>v!==null&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const ref=v=>typeof v==='string'&&/^[a-f0-9]{32}$/.test(v);
export const SUGGESTION_HELP='reviews suggestion list ID --repo REPO --head SHA --layer ITEM [--json]\nreviews suggestion focus ID --repo REPO --head SHA --layer ITEM --ref REF [--json]\n  Also: reviews notes suggestions|focus-suggestion ID with the same flags. Lists only available native verdict-preview suggestion references; focus consumes a reference, never edits or submits.\n';
export function isSuggestionAction(a){
 const keys=['kind','op','id','repo','head','layer'];
 return ['suggestion-list','suggestion-focus'].includes(a?.op)&&shape(a,a.op==='suggestion-focus'?[...keys,'ref']:keys)&&a.kind==='review-detail'&&exactId(a.id)&&repoWord(a.repo)&&sha(a.head)&&a.layer===(a.id.startsWith('change:')?a.id.split(':')[2]:`#${a.id.split('/').at(-1)}`)&&(a.op==='suggestion-list'||ref(a.ref));
}
export function parseSuggestionArgs(command,args){
 if(command!=='reviews')return;
 if(args[0]==='notes'&&['suggestions','focus-suggestion'].includes(args[1]))args=['suggestion',args[1]==='suggestions'?'list':'focus',...args.slice(2)];
 if(args[0]!=='suggestion')return;
 const [,verb,id,...words]=args;const action={kind:'review-detail',op:`suggestion-${verb}`,id};let json=false;
 while(words.length){const flag=words.shift(); if(flag==='--json'&&!json){json=true;continue;}const k=flag.slice(2);if(!flag.startsWith('--')||!['repo','head','layer','ref'].includes(k)||Object.hasOwn(action,k))throw Error(SUGGESTION_HELP);action[k]=words.shift();}
 if(!isSuggestionAction(action))throw Error(SUGGESTION_HELP);return {action,json};
}
export function matchesSuggestion(action,v){
 const r=v?.reviewDetail,s=r?.state;
 return isSuggestionAction(action)&&isSuggestionAction(r?.action)&&Object.keys(action).every(k=>action[k]===r.action[k])&&v.screen==='review'&&v.visible===true&&v.selection===action.id&&v.overlay==='dialog'&&v.overlayStack?.length===1&&v.overlayStack[0]==='review-verdict'&&(action.op==='suggestion-list'?shape(s,['status','suggestions'])&&s.status==='observed'&&Array.isArray(s.suggestions)&&s.suggestions.length<=256&&s.suggestions.every(row=>shape(row,['ref','note'])&&ref(row.ref)&&repoWord(row.note))&&new Set(s.suggestions.map(row=>row.ref)).size===s.suggestions.length&&new Set(s.suggestions.map(row=>row.note)).size===s.suggestions.length:shape(s,['status','control','ref'])&&s.status==='human-handoff'&&s.control==='Use it'&&s.ref===action.ref);
}

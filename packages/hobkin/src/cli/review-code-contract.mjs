import { exactId, sha } from './review-journey-contract.mjs';
export const REVIEW_CODE_HELP='  reviews code ID --repo REPO --head SHA --layer ITEM --file PATH [--side added|deleted --lines A:B]\n  open review ID --repo REPO --head SHA --layer ITEM --file PATH [--side added|deleted --lines A:B]  open only an exact prepared reader\n  reviews code ID --repo REPO --head SHA --layer ITEM --move read|next-file|prev-file|next-unseen|prev-unseen|first|last|next-line|prev-line|next-all|prev-all|next-hunk|prev-hunk|single|split|context|whole|mark|return|resume|focus|hide|larger|smaller\n';
const words=v=>typeof v==='string'&&v.length>0&&v.length<=512&&!/[\p{Cc}\p{Cf}]/u.test(v);
const path=v=>words(v)&&!v.startsWith('/')&&!v.includes('\\')&&v.split('/').every(p=>p!=='.'&&p!=='..'&&p);
const moves=['read','next-file','prev-file','next-unseen','prev-unseen','first','last','next-line','prev-line','next-all','prev-all','next-hunk','prev-hunk','single','split','context','whole','mark','return','resume','focus','hide','larger','smaller'];
const range=v=>typeof v==='string'&&/^[1-9]\d{0,6}:[1-9]\d{0,6}$/.test(v)&&Number(v.split(':')[0])<=Number(v.split(':')[1]);
export function isCodeAction(v){
 if(!v||v.kind!=='review-detail'||v.op!=='code'||!exactId(v.id)||!sha(v.head)||!words(v.repo)||v.layer!==(v.id.startsWith('change:')?v.id.split(':')[2]:`#${v.id.split('/').at(-1)}`))return false;
 if(!Object.keys(v).every(k=>['kind','op','id','head','layer','repo','file','side','lines','move'].includes(k)))return false;
 if('move' in v)return moves.includes(v.move)&&!('file' in v||'side' in v||'lines' in v);
 return path(v.file)&&('side' in v||'lines' in v?['added','deleted'].includes(v.side)&&range(v.lines):true);
}
export function parseCodeArgs(command,args){
 const open=command==='open'&&args[0]==='review'&&args.includes('--file');
 if(!open&&!(command==='reviews'&&args[0]==='code'))return;
 const [_,id,...rest]=args; const action={kind:'review-detail',op:'code',id};let json=false;
 while(rest.length){const flag=rest.shift();if(flag==='--json'&&!json){json=true;continue;}const key=flag?.slice(2);if(!['head','repo','layer','file','side','lines','move'].includes(key)||flag!==`--${key}`||Object.hasOwn(action,key))throw Error(REVIEW_CODE_HELP);action[key]=rest.shift();}
 if(!isCodeAction(action))throw Error(REVIEW_CODE_HELP);return {action,json};
}
const shape=(v,fields)=>v!==null&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===fields.length&&fields.every(k=>Object.hasOwn(v,k));
const number=v=>v===null||Number.isSafeInteger(v)&&v>0;
const line=v=>shape(v,['kind','oldLine','newLine','text'])&&['context','added','removed'].includes(v.kind)&&number(v.oldLine)&&number(v.newLine)&&typeof v.text==='string'&&(v.kind==='added'?v.oldLine===null&&v.newLine!==null:v.kind==='removed'?v.oldLine!==null&&v.newLine===null:v.oldLine!==null&&v.newLine!==null);
const row=(v,split)=>shape(v,['kind','hidden'])&&v.kind==='gap'&&Number.isSafeInteger(v.hidden)&&v.hidden>0||(!split?line(v):shape(v,['kind','left','right'])&&v.kind==='split'&&(v.left!==null||v.right!==null)&&(v.left===null||line(v.left))&&(v.right===null||line(v.right)));
export function matchesCode(action,view){
 const receipt=view?.reviewDetail, s=receipt?.state;
 if(!isCodeAction(action)||!isCodeAction(receipt?.action)||JSON.stringify(Object.keys(action).sort())!==JSON.stringify(Object.keys(receipt.action).sort())||!Object.keys(action).every(k=>action[k]===receipt.action[k])||!shape(s,['look','file','side','start','end','text','split','whole','seen','code','panelShare','binary','rows','rowsBefore','rowsOmitted']))return false;
 if(!['code','graph'].includes(s.look)||!(s.file===null||path(s.file))||!(s.side===null||['added','deleted'].includes(s.side))||![s.start,s.end].every(number)||!Array.isArray(s.text)||!s.text.every(t=>typeof t==='string')||s.text.length>2000||new TextEncoder().encode(JSON.stringify(s.text)).byteLength>24576||typeof s.split!=='boolean'||typeof s.whole!=='boolean'||typeof s.seen!=='boolean'||!(s.code===null||words(s.code))||typeof s.binary!=='boolean'||typeof s.panelShare!=='number'||s.panelShare<0.2||s.panelShare>0.7||!Array.isArray(s.rows)||s.rows.length>200||!s.rows.every(r=>row(r,s.split))||new TextEncoder().encode(JSON.stringify(s.rows)).byteLength>24576||!Number.isSafeInteger(s.rowsOmitted)||s.rowsOmitted<0||!Number.isSafeInteger(s.rowsBefore)||s.rowsBefore<0||s.rowsBefore>s.rowsOmitted)return false;
 if(s.side===null?(s.start!==null||s.end!==null||s.text.length!==0):(s.start===null||s.end===null||s.start>s.end||s.text.length!==s.end-s.start+1))return false;
 if(s.binary&&(s.side!==null||s.rows.length||s.rowsOmitted))return false;
 if(action.file&&(s.file!==action.file||s.look!=='code'))return false;
 if(action.lines){const [start,end]=action.lines.split(':').map(Number);if(s.side!==action.side||s.start!==start||s.end!==end)return false;}
 if(action.move==='return'&&s.look!=='graph'||action.move==='focus'&&(s.look!=='graph'||s.code===null)||action.move==='hide'&&(s.look!=='graph'||s.code!==null)||['larger','smaller'].includes(action.move)&&(s.look!=='graph'||s.code===null)||action.move==='split'&&!s.split||action.move==='single'&&s.split||action.move==='whole'&&!s.whole)return false;
 return true;
}

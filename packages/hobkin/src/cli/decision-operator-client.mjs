import { readFile,realpath } from 'node:fs/promises';
import { join,basename,dirname } from 'node:path';
import { resolveDataRoot } from './migration/admission.mjs';
import { parseDecisionOperator,DECISION_OPERATOR_HELP,operatorRef } from './decision-operator-contract.mjs';
import { isActionWindowView } from './action-window-contract.mjs';

const validId = value => typeof value==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,255}$/.test(value);
function validateReceipt(body,request,home,token) {
  const invalid=()=>{throw Error('Invalid Action Item receipt; if a choice was attempted, do not retry blindly.')};
  if(!body||body.ok!==true||body.home!==home||body.op!==request.op||JSON.stringify(body).includes(token))invalid();
  const fields=Object.keys(body);
  if(request.op==='list'||request.op==='show') {
    if(fields.length!==4||!Array.isArray(body.rows)||body.rows.some(row=>!row||!operatorRef(row.ref)))invalid();
    const rows=body.rows.map(({ref,...row})=>row);
    if(!isActionWindowView({screen:'actions',revision:0,visible:true,focus:null,overlay:null,overlayStack:[],selection:null,actionItems:{op:request.op,rows}})||request.op==='show'&&rows[0]?.id!==request.id)invalid();
    return body;
  }
  if(body.id!==request.id)invalid();
  if(request.op==='dismiss') {if(fields.length!==5||body.status!=='dismissed-unanswered')invalid();return body;}
  if(!['handler-completed','selection-saved'].includes(body.status)||fields.length!==(body.delivery?6:5))invalid();
  if(body.delivery) {
    if(body.status!=='handler-completed')invalid();
    const d=body.delivery,n=Object.keys(d).length;
    if(!(d.recipient==='main'&&n===3&&validId(d.message)&&['accepted','queued'].includes(d.status)||d.recipient==='routine'&&n===3&&validId(d.routine)&&d.status==='durable-note'||d.recipient==='work'&&n===4&&validId(d.project)&&validId(d.item)&&d.status==='queued-work'||d.recipient==='deploy'&&n===4&&validId(d.project)&&validId(d.approval)&&d.status==='queued-deploy'||d.recipient==='outside'&&n===2&&d.status==='durable-inbox'))invalid();
  }
  return body;
}
export async function runDecisionOperator(root,args) {
  const parsed=parseDecisionOperator(args);
  if(parsed.help)return DECISION_OPERATOR_HELP;
  const {request,json}=parsed;
  let home,dataRoot,address;
  try{home=await realpath(root);if(basename(home)==='data'&&basename(dirname(dirname(home)))==='migration')throw Error();dataRoot=resolveDataRoot(home);address=JSON.parse(await readFile(join(home,'client','host.json'),'utf8'));}catch{throw Error('The selected Hobkin home is unavailable.')}
  const {port,token}=address??{};
  if(!Number.isInteger(port)||port<1||port>65535||typeof token!=='string'||!/^[A-Za-z0-9._~+/-]+=*$/.test(token))throw Error('Invalid Hobkin host address.');
  let response,body;
  try{
    response=await fetch(`http://127.0.0.1:${port}/decision-operator`,{method:'POST',redirect:'manual',signal:AbortSignal.timeout(['list','show'].includes(request.op)?8000:180000),headers:{authorization:`Bearer ${token}`,'X-Hobkin-Home':encodeURIComponent(home),'X-Hobkin-Data-Root':encodeURIComponent(dataRoot),'content-type':'application/json'},body:JSON.stringify(request)});
    const chunks=[];let size=0;
    for await(const chunk of response.body){size+=chunk.length;if(size>65536)throw Error();chunks.push(chunk)}
    body=JSON.parse(Buffer.concat(chunks).toString('utf8'));
  }catch{throw Error('Action Item operation unavailable or result unknown. Do not retry a decision blindly.');}
  if(!response.ok&&body?.ok===false&&['stale','declined','invalid','unavailable','unsupported','busy','indeterminate'].includes(body.code))throw Error(`Action Item request: ${body.code}. ${body.code==='indeterminate'?'Inspect Actions and Chat; do not retry blindly.':''}`);
  if(!response.ok)throw Error('Action Item request unavailable.');
  const result=validateReceipt(body,request,home,token);
  if(json)return `${JSON.stringify(result)}\n`;
  return `${JSON.stringify(result,null,2)}\n${result.status==='selection-saved'?'The choice and fallback notice were saved in Chat; outcome unconfirmed. Nothing was retried.\n':result.status==='handler-completed'?'Native handler completed. This is not a claim that a queued job, merge, deploy, or follow-on plan executed successfully.\n':''}`;
}

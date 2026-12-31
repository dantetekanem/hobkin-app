import { readFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { resolveDataRoot } from './migration/admission.mjs';

export const REVIEW_PREPARE_HELP = '  reviews prepare|refresh|stop|make-stack ID [--head SHA] [--preview] [--json]  exact native review operation; all but refresh need independent human approval\n  reviews refresh ID --head SHA [--preview] [--json]  also available from a durable turn; runs in the background at once, asks the user nothing and opens nothing';
const ops = ['prepare','refresh','stop','make-stack'];
const sha = /^[a-f0-9]{40}$/;
const id = /^(?:change:[a-z0-9][a-z0-9-]{0,63}:[A-Za-z0-9][A-Za-z0-9._-]{0,63}|pr:(?:[a-z][a-z0-9-]{0,31}:)?[a-z0-9][a-z0-9._-]{0,99}\/[a-z0-9][a-z0-9._-]{0,99}\/[1-9][0-9]{0,8})$/;
export function parseReviewPrepareArgs(command,args) {
  if (command !== 'reviews' || !ops.includes(args[0])) return undefined;
  const [op,target,...flags] = args;
  if (!id.test(target ?? '')) throw Error(REVIEW_PREPARE_HELP);
  const action = {op,id:target,preview:false}; let json=false; const seen=new Set();
  while (flags.length) {
    const flag=flags.shift(); if(seen.has(flag)) throw Error(REVIEW_PREPARE_HELP); seen.add(flag);
    if(flag==='--head') { action.head=flags.shift(); if(!sha.test(action.head??'')) throw Error(REVIEW_PREPARE_HELP); }
    else if(flag==='--preview') action.preview=true;
    else if(flag==='--json') json=true;
    else throw Error(REVIEW_PREPARE_HELP);
  }
  return {action,json};
}
export async function runReviewPrepare(root,{action,json},{output=process.stdout,env=process.env}={}) {
  // A pinned refresh starts at once: the host checks the exact commit and range and asks the user nothing.
  // Other review actions from conversations stay on the scoped review command.
  if (env.HOBKIN_TURN && (action.op !== 'refresh' || !sha.test(action.head ?? ''))) {
    throw Error('Review conversations must use hobkin review for other actions. To request a background rebuild, use reviews refresh ID --head SHA.');
  }
  const home=await realpath(root), dataRoot=resolveDataRoot(home);
  const {port,token}=JSON.parse(await readFile(join(home,'client','host.json'),'utf8'));
  if(!Number.isInteger(port)||port<1||port>65535||typeof token!=='string'||!/^[A-Za-z0-9._~+/-]+=*$/.test(token)) throw Error('Invalid live host address.');
  // A host still running code from before rebuilds stopped asking does not know `quiet`, and refuses it before its sheet.
  const quiet=action.op==='refresh'&&!action.preview;
  let response, receipt;
  try {
    response=await fetch(`http://127.0.0.1:${port}/reviews/preparation`,{method:'POST',redirect:'manual',signal:AbortSignal.timeout(110000),headers:{authorization:`Bearer ${token}`,'X-Hobkin-Home':encodeURIComponent(home),'X-Hobkin-Data-Root':encodeURIComponent(dataRoot),'content-type':'application/json'},body:JSON.stringify(quiet?{...action,quiet:true}:action)});
    if(!response.body) throw Error();
    const pieces=[];let size=0;for await(const chunk of response.body){size+=chunk.length;if(size>65536)throw Error();pieces.push(chunk)}
    receipt=JSON.parse(Buffer.concat(pieces).toString('utf8'));
  } catch { throw Error('Review result unavailable or unknown. Do not retry blindly.'); }
  if(quiet&&response.status===400) throw Error('The running Hobkin has not loaded rebuilds without a question yet. Nothing was rebuilt and nobody was asked. It loads them by itself once nothing runs; try again then.');
  if(!response.ok) throw Error(typeof receipt?.error==='string' ? receipt.error : 'Review operation refused or unconfirmed.');
  if(receipt?.op!==action.op||receipt.id!==action.id||!sha.test(receipt.head??'')||!sha.test(receipt.base??'')||(action.head&&receipt.head!==action.head)||!['preview','admitted','stop-requested','already','refused'].includes(receipt.status)||(action.preview!==(receipt.status==='preview'))||typeof receipt.generation!=='string') throw Error('Review operation receipt invalid. Do not retry blindly.');
  if(json||action.preview) output.write(JSON.stringify(receipt,null,2)+'\n');
  else output.write(`${receipt.op} ${receipt.id} at ${receipt.head}: ${receipt.status}${receipt.run ? ` (run ${receipt.run})` : ''}${receipt.hobkin ? ` (Hobkin ${receipt.hobkin}${!receipt.run ? ', no new run ID' : ''})` : ''}. ${receipt.status==='refused'?'No admission verified.':'This is an admission receipt, not completion.'}\n`);
  if(receipt.status==='refused') throw Error('Review operation refused.');
  return receipt;
}

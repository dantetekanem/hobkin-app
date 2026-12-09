import { readFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { resolveDataRoot } from './migration/admission.mjs';
import { exactId, sha } from './review-journey-contract.mjs';
import { matchesReviewWorkspace } from './review-workspace-contract.mjs';
import { repoWord, isVerdictFocusAction, matchesVerdictFocus } from './review-verdict-focus-contract.mjs';
const verdicts=['approve','approve-merge','request-changes','comment','discuss','discard','discard-branch','remove-review'];
export const REVIEW_VERDICT_HELP='  reviews preview|submit ID --head SHA [--repo REPO] --verdict approve|approve-merge|request-changes|comment|discuss|discard|discard-branch|remove-review [--json]  submit requests independent native confirmation or hands off; no shell approval';
export function parseReviewVerdictArgs(command,args){
  if(command!=='reviews'||!['preview','submit'].includes(args[0]))return;
  const [op,id,...flags]=args;const action={op,id};let json=false;
  while(flags.length){const flag=flags.shift();if(flag==='--json'&&!json){json=true;continue;}
    if(flag==='--repo'&&!Object.hasOwn(action,'repo')){action.repo=flags.shift();if(!repoWord(action.repo))throw Error(REVIEW_VERDICT_HELP);continue;}
    if(!['--head','--verdict'].includes(flag)||Object.hasOwn(action,flag.slice(2)))throw Error(REVIEW_VERDICT_HELP);
    action[flag.slice(2)]=flags.shift();}
  if(!exactId(id)||!sha(action.head)||!verdicts.includes(action.verdict))throw Error(REVIEW_VERDICT_HELP);
  return {action,json};
}
export async function runReviewVerdict(root,{action,json},{output=process.stdout,env=process.env,fetchImpl=fetch,focusUi}={}){
  if(env.HOBKIN_TURN)throw Error('Review conversations must use hobkin review, not reviews verdict commands.');
  const home=await realpath(root),dataRoot=resolveDataRoot(home);
  const {port,token}=JSON.parse(await readFile(join(home,'client','host.json'),'utf8'));
  if(!Number.isInteger(port)||port<1||port>65535||typeof token!=='string'||!/^[A-Za-z0-9._~+/-]+=*$/.test(token))throw Error('Invalid live host address.');
  let response,receipt;
  try{
    response=await fetchImpl(`http://127.0.0.1:${port}/reviews/verdict`,{method:'POST',redirect:'manual',signal:AbortSignal.timeout(110000),headers:{authorization:`Bearer ${token}`,'X-Hobkin-Home':encodeURIComponent(home),'X-Hobkin-Data-Root':encodeURIComponent(dataRoot),'content-type':'application/json'},body:JSON.stringify(action)});
    const chunks=[];let size=0;for await(const chunk of response.body){size+=chunk.length;if(size>65536)throw Error();chunks.push(chunk)}
    receipt=JSON.parse(Buffer.concat(chunks).toString('utf8'));
  }catch{throw Error('Verdict receipt unavailable or unknown. Do not retry blindly.');}
  if(!response.ok)throw Error(typeof receipt?.error==='string'?receipt.error:'Verdict refused or unconfirmed.');
  if(receipt?.id!==action.id||receipt.repo!==action.repo||receipt.head!==action.head||receipt.verdict!==action.verdict||receipt.op!==action.op||!sha(receipt.base)||!Array.isArray(receipt.lines)||!receipt.lines.every(line=>typeof line==='string')||Object.hasOwn(receipt,'confirm')||Object.hasOwn(receipt,'fingerprint')||!(action.op==='preview'?receipt.status==='preview':['handoff','removed'].includes(receipt.status))||receipt.status==='removed'&&(action.verdict!=='remove-review'||receipt.handoff!==null)||receipt.status==='handoff'&&(typeof receipt.handoff!=='string'||!receipt.handoff))throw Error('Invalid verdict receipt. Do not retry blindly.');
  if(receipt.status==='preview') {
    // Seen marks are kept by the mounted native reviewer, not inferred from the saved graph.
    receipt.unseenSource='unavailable';
    const read={kind:'review-workspace',family:'view',op:'read',id:action.id,head:action.head,layer:receipt.layer};
    try { const drive=focusUi??(await import('./ui-drive.mjs')).runUiDrive;
      const observed=JSON.parse(await drive(root,{action:read,json:true},fetchImpl));
      if(matchesReviewWorkspace(read,observed.view)) {receipt.unseen=observed.view.reviewWorkspace.state.remainingUnseen;receipt.unseenSource='mounted-review';}
    } catch { /* Not every exact prepared review has a mounted native reader. */ }
  }
  if(receipt.status==='handoff') {
    const focusAction={kind:'review-detail',op:'verdict-focus',id:action.id,head:action.head,repo:action.repo??receipt.project,layer:receipt.layer,verdict:action.verdict};
    if(isVerdictFocusAction(focusAction)) {
      try { const drive=focusUi??(await import('./ui-drive.mjs')).runUiDrive;
        const focused=JSON.parse(await drive(root,{action:focusAction,json:true},fetchImpl));
        if(!matchesVerdictFocus(focusAction,focused.view))throw Error();
        receipt.focused=focused.view.reviewDetail.state.control;
      } catch {receipt.focused=null;}
    } else receipt.focused=null;
    receipt.notice=receipt.focused?'Native control focused. Nothing was submitted.':'Native control could not be focused; nothing was submitted.';
  }
  output.write(JSON.stringify(receipt,null,json?0:2)+'\n');
  return receipt;
}

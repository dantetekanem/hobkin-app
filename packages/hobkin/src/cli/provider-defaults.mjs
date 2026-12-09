import { readFile, realpath } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { resolveDataRoot } from './migration/admission.mjs';
import { runUiDrive } from './ui-drive.mjs';

export const PROVIDER_HELP = `Usage: hobkin providers show claude-code|antigravity [--json]
       hobkin providers configure claude-code|antigravity --if-version REV [--enabled true|false] [--work true|false] [--delegated-jobs true|false] [--routines true|false]
         [--model default|MODEL] [--effort tier|low|medium|high|xhigh|max] [--permissions auto|ask|edits|all] [--sandbox true|false] [--json]
       hobkin providers open claude-code|antigravity [--json]
Saved defaults govern future eligible Work, delegated jobs and routines; main stays Pi. Explicit tier/session routing can differ. Native confirmation is required for a change; --sandbox is Antigravity only. Account default is model 'default'. Account model catalog and sign-in may be unmeasured; unavailable choices require the native Agent providers settings tile. Open hands off to the named native provider tile for human selection; no change or readiness probe is asserted.
`;
const providers = ['claude-code','antigravity'];
const aliases = ['default','opus','sonnet','haiku','fable'];
const efforts = ['tier','low','medium','high','xhigh','max'];
const permissions = ['auto','ask','edits','all'];
const modelPattern = /^(?:default|[a-z0-9][a-z0-9._-]{0,127})$/;
const revisionPattern = /^[a-f0-9]{64}$/;
const kindFlags = {'--work':'work','--delegated-jobs':'sessions','--routines':'routines'};
const bool = value => {if(value==='true') return true;if(value==='false') return false;throw Error('Expected true or false.');};
const record = value => !!value && typeof value==='object' && !Array.isArray(value);
const keys = (value, names) => record(value) && Object.keys(value).length===names.length && names.every(key=>Object.hasOwn(value,key));
const boolOrNull = value => value===null || typeof value==='boolean';
const safeModel = (provider,value) => typeof value==='string' && (provider==='claude-code'?aliases.includes(value):modelPattern.test(value));
export function parseProviderArgs(args) {
  if (!args.length || args.length===1 && ['help','--help'].includes(args[0])) return {help:true};
  const [op,provider,...rest]=args;
  if (!['show','configure','open'].includes(op) || !providers.includes(provider)) throw Error(PROVIDER_HELP);
  const patch={},seen=new Set();let json=false,revision;
  for(let i=0;i<rest.length;i++){
    const flag=rest[i];if(seen.has(flag))throw Error(PROVIDER_HELP);seen.add(flag);
    if(flag==='--json'){json=true;continue;}
    if(op!=='configure'||i+1>=rest.length)throw Error(PROVIDER_HELP);
    const value=rest[++i];
    if(flag==='--if-version'&&revisionPattern.test(value))revision=value;
    else if(Object.hasOwn(kindFlags,flag)){patch.kinds??={};patch.kinds[kindFlags[flag]]=bool(value);}
    else if(flag==='--enabled'||flag==='--sandbox'&&provider==='antigravity')patch[flag.slice(2)]=bool(value);
    else if(flag==='--model'&&safeModel(provider,value))patch.model=value;
    else if(flag==='--effort'&&efforts.includes(value))patch.effort=value;
    else if(flag==='--permissions'&&permissions.includes(value))patch.permissions=value;
    else throw Error(PROVIDER_HELP);
  }
  if(op==='configure'&&(!revision||!Object.keys(patch).length))throw Error(PROVIDER_HELP);
  return {json,request:{op,provider,...(op==='configure'?{revision,patch}:{})}};
}
function validSaved(provider,value){
  return keys(value,['enabled','kinds','model','effort','permissions',...(provider==='antigravity'?['sandbox']:[])]) && typeof value.enabled==='boolean' && keys(value.kinds,['work','sessions','routines']) && Object.values(value.kinds).every(v=>typeof v==='boolean') && safeModel(provider,value.model) && efforts.includes(value.effort) && permissions.includes(value.permissions) && (provider!=='antigravity'||typeof value.sandbox==='boolean');
}
function validAvailability(value){return (keys(value,['installed','signedIn'])||keys(value,['installed','signedIn','models'])) && boolOrNull(value.installed)&&boolOrNull(value.signedIn)&&(!Object.hasOwn(value,'models')||Array.isArray(value.models)&&value.models.length<=128&&value.models.every(model=>keys(model,['id','efforts'])&&safeModel('antigravity',model.id)&&model.id!=='default'&&Array.isArray(model.efforts)&&model.efforts.length<=5&&model.efforts.every(e=>e!=='tier'&&efforts.includes(e))));}
function validated(request,body,home,token){
  const {provider}=request;
  if(!keys(body,['ok','home','provider','revision','main','outcome','saved','availability','other','futureWithoutOverride','scope','live'])||body.ok!==true||body.home!==home||body.provider!==provider||typeof body.revision!=='string'||!revisionPattern.test(body.revision)||body.main!=='pi'||body.scope!=='future-defaults'||body.live!=='not-measured'||!validSaved(provider,body.saved)||!validSaved(provider==='claude-code'?'antigravity':'claude-code',body.other)||!validAvailability(body.availability)||!keys(body.futureWithoutOverride,['work','sessions','routines'])||!Object.values(body.futureWithoutOverride).every(engine=>['pi',...providers].includes(engine))||!(request.op==='show'?body.outcome==='observed':['saved','unchanged'].includes(body.outcome))||JSON.stringify(body).includes(token))throw Error('Invalid provider defaults receipt. A change may have been saved; inspect the native Settings before retrying.');
  if(request.op==='configure') {
    const {kinds,...fields}=request.patch;
    if(Object.entries(fields).some(([key,value])=>body.saved[key]!==value)||kinds&&Object.entries(kinds).some(([key,value])=>body.saved.kinds[key]!==value))throw Error('Provider defaults receipt does not match the requested policy. Inspect Settings before retrying.');
  }
  const claude=provider==='claude-code'?body.saved:body.other, agy=provider==='antigravity'?body.saved:body.other;
  if(Object.entries(body.futureWithoutOverride).some(([kind,engine])=>engine!==(agy.enabled&&agy.kinds[kind]?'antigravity':claude.enabled&&claude.kinds[kind]?'claude-code':'pi')))throw Error('Invalid future provider routing receipt. Inspect Settings.');
  return body;
}
export async function runProviderDefaults(root,args){
  const parsed=parseProviderArgs(args);if(parsed.help)return PROVIDER_HELP;
  const {request,json}=parsed;
  if(request.op==='open') return runUiDrive(root,{action:{kind:'open-settings',section:`provider-${request.provider}`},json});
  let home,dataRoot,address;
  try{home=await realpath(root);if(basename(home)==='data'&&basename(dirname(dirname(home)))==='migration')throw Error();dataRoot=resolveDataRoot(home);address=JSON.parse(await readFile(join(home,'client','host.json'),'utf8'));}catch{throw Error('The selected Hobkin home is unavailable.');}
  const {port,token}=address??{};
  if(!Number.isInteger(port)||port<1||port>65535||typeof token!=='string'||!/^[A-Za-z0-9._~+/-]+=*$/.test(token))throw Error('Invalid Hobkin host address.');
  let response,body;
  try{
    response=await fetch(`http://127.0.0.1:${port}/providers/defaults`,{method:'POST',redirect:'manual',signal:AbortSignal.timeout(request.op==='show'?8000:180000),headers:{authorization:`Bearer ${token}`,'X-Hobkin-Home':encodeURIComponent(home),'X-Hobkin-Data-Root':encodeURIComponent(dataRoot),'content-type':'application/json'},body:JSON.stringify(request)});
    const chunks=[];let size=0;
    for await(const chunk of response.body){size+=chunk.length;if(size>65536)throw Error();chunks.push(chunk);}
    body=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));
  }catch{throw Error('Provider defaults unavailable or outcome unknown. Inspect Settings; no retry was made.');}
  if(!response.ok){const known=body?.ok===false&&['declined','stale','invalid','busy','unsupported','unavailable','partial-or-unknown'].includes(body.code);throw Error(`Provider defaults: ${known?body.code:'unavailable'}. Inspect the ${request.provider} tile in Agent providers; no retry was made.`);}
  const result=validated(request,body,home,token);
  return json?`${JSON.stringify(result)}\n`:`${JSON.stringify(result,null,2)}\nSaved defaults only; future eligible jobs may use them, subject to routing, authentication and availability. Install readiness is a passive executable lookup; sign-in or live availability not measured when null. No current session was changed.\n`;
}

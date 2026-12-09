export * from './voice-settings-contract.mjs';
import {voiceSettingsAction,fields,version,exact} from './voice-settings-contract.mjs';

import {readFile,realpath} from 'node:fs/promises';
import {join} from 'node:path';
import {resolveDataRoot} from './migration/admission.mjs';
export async function runVoiceSettings(root,{action,json}) {
  if(!voiceSettingsAction(action)||action.kind==='voice-settings-focus') throw Error('Invalid voice settings request.');
  let home,dataRoot,address;
  try{home=await realpath(root);dataRoot=resolveDataRoot(home);address=JSON.parse(await readFile(join(home,'client','host.json'),'utf8'));}catch{throw Error('Voice settings unavailable.');}
  const {port,token}=address??{};
  if(!Number.isInteger(port)||port<1||port>65535||typeof token!=='string'||!/^[A-Za-z0-9._~+/-]+=*$/.test(token))throw Error('Voice settings unavailable.');
  let response,body;
  try{
    response=await fetch(`http://127.0.0.1:${port}/voice/settings`,{method:'POST',redirect:'manual',signal:AbortSignal.timeout(8000),headers:{authorization:`Bearer ${token}`,'X-Hobkin-Home':encodeURIComponent(home),'X-Hobkin-Data-Root':encodeURIComponent(dataRoot),'content-type':'application/json'},body:JSON.stringify(action)});
    const chunks=[];let size=0;
    for await(const chunk of response.body){size+=chunk.length;if(size>4096)throw Error();chunks.push(chunk);}
    body=JSON.parse(Buffer.concat(chunks).toString('utf8'));
  }catch{throw Error('Voice settings unavailable or result unknown; no retry was made.');}
  if(!response.ok)throw Error(body?.status==='conflict'?'Voice settings revision changed; inspect again.':'Voice settings unavailable.');
  const invalid=()=>{throw Error('Invalid voice settings receipt.');};
  if(JSON.stringify(body).includes(token))invalid();
  if(exact(body,['status','field'])&&body.status==='handoff'&&body.field==='enabled'&&action.kind==='voice-settings-set'&&action.field==='enabled') return json?`${JSON.stringify(body)}\n`:'Human approval required: use voice settings focus enabled and change the native switch. Nothing was saved or started.\n';
  if(!exact(body,['status','settings'])||body.status!==(action.kind==='voice-settings-get'?'ok':'saved'))invalid();
  const s=body.settings;
  if(!exact(s,['version','enabled','persona','thinking','personality','credentials','scope'])||!version(s.version)||![true,false,null].includes(s.enabled)||!fields.persona.includes(s.persona)||!fields.thinking.includes(s.thinking)||!['custom','none',...fields.starter].includes(s.personality)||s.scope!=='persisted-selection'||!exact(s.credentials,['savedKey','savedReference'])||typeof s.credentials.savedKey!=='boolean'||typeof s.credentials.savedReference!=='boolean')invalid();
  if(action.kind==='voice-settings-set'&&(action.field==='enabled'||action.field==='thinking'&&s.thinking!==action.value||action.field==='persona'&&s.persona!==action.value||action.field==='starter'&&s.personality!==action.value||action.field==='personality'&&s.personality!=='none'))invalid();
  return `${JSON.stringify(body,null,json?0:2)}\n`;
}

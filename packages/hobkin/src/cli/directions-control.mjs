import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { resolveDataRoot } from './migration/admission.mjs';

export const DIRECTIONS_CONTROL_HELP = `  directions get  read the current home directions and exact version, with native user confirmation
  directions set --if-version VERSION --file -  replace from UTF-8 stdin (at most 65,536 bytes), with native user confirmation
`;
export const DIRECTIONS_CAP = 65536;
export const validDirectionsVersion = value => typeof value === 'string' && /^(missing|[0-9a-f]{64})$/.test(value);
export function directionsRequest(args) {
  if (args.length === 1 && ['help','--help','-h'].includes(args[0])) return {help:true};
  if (args.length === 1 && args[0] === 'get') return {op:'get'};
  if (args.length === 5 && args[0] === 'set' && args[1] === '--if-version' && validDirectionsVersion(args[2]) && args[3] === '--file' && args[4] === '-') return {op:'set',version:args[2]};
  throw Error('Invalid directions operation. Run hobkin directions --help.');
}
export async function runDirectionsControl(root,args,{env=process.env,stdin=process.stdin}={}) {
  const parsed=directionsRequest(args);
  if(parsed.help)return DIRECTIONS_CONTROL_HELP;
  if(Object.keys(env).some(key=>/^HOBKIN_(TURN|RUN|SCHEDULE|ROUTINE|SESSION|JOB)(_|$)/.test(key)&&env[key]))throw Error('Directions control is only available to the user.');
  let request=parsed;
  if(parsed.op==='set') {
    const chunks=[];let size=0;
    try {
      for await(const value of stdin) {
        const chunk=Buffer.from(value);size+=chunk.length;
        if(size>DIRECTIONS_CAP)throw Error();chunks.push(chunk);
      }
      request={...parsed,text:new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(Buffer.concat(chunks,size))};
    } catch {throw Error('Directions input must be UTF-8 and at most 65,536 bytes. Nothing was sent.');}
  }
  let home,dataRoot,address;
  try {
    home=await realpath(root);dataRoot=resolveDataRoot(home);
    const fd=await open(join(home,'client','host.json'),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    try {
      const info=await fd.stat();
      if(!info.isFile()||info.uid!==process.getuid()||info.nlink!==1||(info.mode&0o077)||info.size>1024)throw Error();
      const buffer=Buffer.alloc(1025);const {bytesRead}=await fd.read(buffer,0,buffer.length,0);
      if(bytesRead!==info.size)throw Error();
      address=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(buffer.subarray(0,bytesRead)));
      if(!Number.isInteger(address.port)||address.port<1||address.port>65535||typeof address.token!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(address.token)||!Number.isSafeInteger(address.pid)||address.pid<1)throw Error();
      process.kill(address.pid,0);
    } finally {await fd.close();}
  } catch {throw Error('No verified live Hobkin host in the selected home.');}
  const {port,token}=address;
  let response,body;
  try {
    response=await fetch(`http://127.0.0.1:${port}/directions-control`,{method:'POST',redirect:'manual',signal:AbortSignal.timeout(180000),headers:{authorization:`Bearer ${token}`,'X-Hobkin-Home':encodeURIComponent(home),'X-Hobkin-Data-Root':encodeURIComponent(dataRoot),'content-type':'application/json'},body:JSON.stringify(request)});
    const chunks=[];let size=0;
    for await(const chunk of response.body){size+=chunk.length;if(size>DIRECTIONS_CAP*6+8192)throw Error();chunks.push(chunk);}
    body=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks,size)));
  } catch {throw Error('Directions operation unavailable or unconfirmed. Check the native Settings editor before retrying.');}
  if(!response.ok||body?.ok!==true||body.home!==home||body.op!==parsed.op||JSON.stringify(body).includes(token))throw Error('Directions operation not confirmed. Check the native Settings editor before retrying.');
  if(parsed.op==='get') {
    if(Object.keys(body).length!==6||!validDirectionsVersion(body.version)||typeof body.text!=='string'||Buffer.byteLength(body.text)>DIRECTIONS_CAP||body.exists!==(body.version!=='missing')||Buffer.from(body.text).toString('utf8')!==body.text||body.exists&&createHash('sha256').update(body.text).digest('hex')!==body.version)throw Error('Directions receipt invalid.');
    return JSON.stringify({version:body.version,exists:body.exists,text:body.text})+'\n';
  }
  if(Object.keys(body).length!==4||!validDirectionsVersion(body.version)||body.version!==createHash('sha256').update(request.text).digest('hex'))throw Error('Save outcome unconfirmed. Check the native Settings editor before retrying.');
  return JSON.stringify({saved:true,version:body.version})+'\n';
}

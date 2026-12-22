import { createHash } from 'node:crypto';
import { realpathSync, lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { resolveDataRoot } from './migration/admission.mjs';

const TIERS = ['fast','mid','high','max'];
const EFFORTS = ['off','minimal','low','medium','high','xhigh','max'];
const model = value => typeof value === 'string' && /^[\w.-]+\/[\w./:@+-]{1,220}$/.test(value);
const version = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const exact = (value, fields) => value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === fields.length && fields.every(k => Object.hasOwn(value,k));
export const MODEL_CONTROL_HELP = `models list [--search TEXT] | update | select MODEL EFFORT --version HASH\n  tiers models  each tier's models by the short name hobkin session --model takes, what is left of each subscription now and what went wrong before\n  tiers show | set fast|mid|high|max MODEL EFFORT --version HASH | follow TIER --version HASH\n  All writes require native confirmation; models list shows the host's last observed authenticated catalog, not an update. Tiers affect future jobs only. models report is outcome analytics.`;
export function validModelControlRequest(r) {
  switch (r?.kind) {
    case 'models.list': return exact(r,['kind']) || exact(r,['kind','search']) && typeof r.search === 'string' && r.search.length > 0 && r.search.length <= 100 && !/[\x00-\x1f\x7f]/.test(r.search);
    case 'models.update': case 'tiers.show': return exact(r,['kind']);
    case 'models.select': return exact(r,['kind','model','effort','version']) && model(r.model) && EFFORTS.includes(r.effort) && version(r.version);
    case 'tiers.set': return exact(r,['kind','tier','model','effort','version']) && TIERS.includes(r.tier) && model(r.model) && EFFORTS.includes(r.effort) && version(r.version);
    case 'tiers.follow': return exact(r,['kind','tier','version']) && TIERS.includes(r.tier) && version(r.version);
    default: return false;
  }
}
export function parseModelControl(command, words) {
  const args = [...words], json = args.at(-1) === '--json';
  if (json) args.pop();
  const [action,...tail] = args;
  const request = {kind:`${command}.${action}`};
  if (request.kind === 'models.list' && tail.length === 2 && tail[0] === '--search') request.search = tail[1];
  else if (request.kind === 'models.select' && tail.length === 4 && tail[2] === '--version') Object.assign(request,{model:tail[0],effort:tail[1],version:tail[3]});
  else if (request.kind === 'tiers.set' && tail.length === 5 && tail[3] === '--version') Object.assign(request,{tier:tail[0],model:tail[1],effort:tail[2],version:tail[4]});
  else if (request.kind === 'tiers.follow' && tail.length === 3 && tail[1] === '--version') Object.assign(request,{tier:tail[0],version:tail[2]});
  else if (tail.length) throw Error(`Usage: hobkin ${MODEL_CONTROL_HELP}`);
  if (!validModelControlRequest(request)) throw Error(`Usage: hobkin ${MODEL_CONTROL_HELP}`);
  return {request,json};
}
export function catalogView(state, search = '') {
  if (!state) return {availability:'unknown',models:[]};
  const known = new Map(state.providers.map(p=>[p.id,p.connected]));
  const query = search.toLowerCase();
  // getAvailable is the authority even for a launcher/custom route whose provider has no
  // browser/key hint; a known disconnected route is never presented as available.
  const models = state.models.filter(m=>known.get(m.provider)!==false && model(`${m.provider}/${m.id}`)).map(m=>({id:`${m.provider}/${m.id}`,name:String(m.name).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu,'').slice(0,200),efforts:m.thinking.filter(e=>EFFORTS.includes(e))})).filter(m=>!query || `${m.id} ${m.name}`.toLowerCase().includes(query)).sort((a,b)=>a.id.localeCompare(b.id));
  return {availability:'host-observed',models};
}
export const modelControlsVersion = snapshot => createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');

/** Private owner-bound transport. No generic command names or browser endpoint. */
export async function runModelControl(root, request, json=false) {
  const home = realpathSync(root), dataRoot = resolveDataRoot(home), addressPath = join(home,'client','host.json');
  let address;
  try {
    const stat = lstatSync(addressPath);
    if (!stat.isFile() || stat.uid !== process.getuid() || stat.nlink !== 1 || stat.mode & 0o077 || stat.size > 1024) throw Error();
    address = JSON.parse(readFileSync(addressPath,'utf8'));
    if (!Number.isInteger(address.port) || address.port < 1 || address.port > 65535 || !/^[A-Za-z0-9_-]{43}$/.test(address.token) || !Number.isInteger(address.pid) || address.pid < 1) throw Error();
    process.kill(address.pid,0);
  } catch { throw Error('No verified live Hobkin host in the selected home.'); }
  let response,result;
  try {
    response = await fetch(`http://127.0.0.1:${address.port}/model-controls`,{method:'POST',redirect:'manual',signal:AbortSignal.timeout(70000),headers:{authorization:`Bearer ${address.token}`,'content-type':'application/json','x-hobkin-home':encodeURIComponent(home),'x-hobkin-data-root':encodeURIComponent(dataRoot)},body:JSON.stringify(request)});
    let size=0;const chunks=[];
    for await(const chunk of response.body){size+=chunk.length;if(size>262144)throw Error();chunks.push(chunk);}
    result=JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch { throw Error('Model-control receipt unavailable or indeterminate. Read again before changing anything.'); }
  if (!response.ok || result?.ok !== true) throw Error(`Model controls: ${['invalid','unavailable','stale','busy','declined','unsupported','indeterminate','forbidden','unauthorized'].includes(result?.code)?result.code:'unavailable'}. Read again before retrying.`);
  if (result.kind!==request.kind || JSON.stringify(result).includes(address.token)) throw Error('Invalid model-control receipt.');
  return `${JSON.stringify(result,null,json?0:2)}\n`;
}

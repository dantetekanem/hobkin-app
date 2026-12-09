import { readFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { resolveDataRoot } from '../migration/admission.mjs';
import { isProjectWindowDestination } from './project-window-contract.mjs';
export function parseWorkProjectDetail(args) {
  if (args[0]!=='project'||args[1]!=='show') return null;
  const [, ,project,...rest]=args;
  if (!isProjectWindowDestination({screen:'project',project}) || rest.length>1 || rest.length===1&&rest[0]!=='--json') throw Error('Expected work project show SLUG.');
  return {project};
}
const invalid=()=>{throw Error('Exact project detail is unavailable or its receipt is invalid.');};
export async function runWorkProjectDetail(root,parsed,{fetch:request=globalThis.fetch}={}) {
  const project=parsed.project;
  if (!isProjectWindowDestination({screen:'project',project})) invalid();
  let home,address;
  try {home=await realpath(root);resolveDataRoot(home);address=JSON.parse(await readFile(join(home,'client','host.json'),'utf8'));} catch {invalid();}
  const {port,token}=address??{};
  if (!Number.isInteger(port)||port<1||port>65535||typeof token!=='string'||!/^[A-Za-z0-9._~+/-]+=*$/.test(token)) invalid();
  let body;
  try {
    const response=await request(`http://127.0.0.1:${port}/work/project/show?project=${project}`,{method:'GET',redirect:'manual',signal:AbortSignal.timeout(8000),headers:{authorization:`Bearer ${token}`,'X-Hobkin-Home':encodeURIComponent(home)}});
    if (!response.ok||!response.body) invalid();
    let total=0; const chunks=[];
    for await(const chunk of response.body) {total+=chunk.length;if(total>256*1024)invalid();chunks.push(chunk);}
    body=JSON.parse(Buffer.concat(chunks).toString());
  } catch {invalid();}
  const p=body?.project;
  if (body?.ok!==true||body.home!==home||typeof body.epoch!=='string'||typeof body.enabled!=='boolean'||p?.slug!==project||typeof p.name!=='string'||!['chosen','proposed','skipped','dropped'].includes(p.state)||!['P0','P1','P2','P3'].includes(p.priority)||typeof p.paused!=='boolean'||!(p.repo===null||typeof p.repo==='string')||JSON.stringify(body).includes(token)) invalid();
  const s=body.sections;
  const count=n=>Number.isSafeInteger(n)&&n>=0;
  if (p.state==='chosen') {
    if (!s||!count(s.queue)||!count(s.waiting)||![s.merged,s.models,s.goals].every(v=>v===null||count(v))||!(s.readiness===null||typeof s.readiness==='boolean')||!Array.isArray(s.working)||!s.working.every(row=>typeof row.id==='string'&&(row.startedAt===null||typeof row.startedAt==='string'))) invalid();
  } else if (s!==null) invalid();
  const routes=body.routes;
  let links=null;
  const text=v=>typeof v==='string'&&v.length<=512&&!/[\p{Cc}\p{Cf}]/u.test(v);
  const nullable=v=>v===null||text(v);
  const pr=v=>v===null||typeof v==='string'&&/^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/pull\/\d+$/.test(v);
  if(p.state==='chosen') {
    if (!routes||!['queue','waiting','models','goals','readiness'].every(k=>Array.isArray(routes[k]))||!routes.queue.every(text)||!routes.waiting.every(r=>text(r?.key)&&r.key.startsWith(`${project}:`)&&nullable(r.review)&&pr(r.pr))||!routes.models.every(r=>text(r?.spec)&&nullable(r.run))||!routes.goals.every(r=>text(r?.id)&&nullable(r.planner))||!routes.readiness.every(r=>text(r?.name)&&nullable(r.action)&&nullable(r.item)&&pr(r.pr))) invalid();
    links={queue:routes.queue,waiting:routes.waiting.map(({key,review,pr})=>({key,review,pr})),models:routes.models.map(({spec,run})=>({spec,run})),goals:routes.goals.map(({id,planner})=>({id,planner})),readiness:routes.readiness.map(({name,action,pr,item})=>({name,action,pr,item}))};
  } else if(routes!==null) invalid();
  return {routes:links,ok:true,home,epoch:body.epoch,enabled:body.enabled,project:{slug:p.slug,name:p.name,state:p.state,priority:p.priority,paused:p.paused,repo:p.repo},sections:s===null?null:{queue:s.queue,working:s.working.map(({id,startedAt})=>({id,startedAt})),waiting:s.waiting,merged:s.merged,models:s.models,goals:s.goals,readiness:s.readiness}};
}

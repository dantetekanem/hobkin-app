import { hostContext } from './named-commands.mjs';

export const wantsYoloReadiness = args => args[0]==='yolo'&&args[1]==='readiness'&&args.length>2;
const slug = v => typeof v==='string'&&/^[a-z0-9][a-z0-9-]{0,59}$/.test(v);
const id = v => typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/.test(v);
const sha = v => typeof v==='string'&&/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(v);
const uuid = v => typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
const safePR = v => v===null||typeof v==='string'&&/^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/pull\/\d+$/.test(v);
const text = v => typeof v==='string'&&v.length<=4096&&!/[\p{Cc}\p{Cf}]/u.test(v);
const help='work yolo readiness show PROJECT | run PROJECT [--preview]\nRun previews the exact default branch and requests native confirmation before queue admission; does not merge or deploy. Waiting approvals remain on Work and the PR.\n';
const bad=()=>{throw Error('Invalid readiness receipt; inspect current Work state. No retry was made.');};

export async function runYoloReadiness(args,{root,output}) {
  const [,,verb,project,...tail]=args;
  if(verb==='--help'&&args.length===3){output.write(help);return 0;}
  const preview=tail.length===1&&tail[0]==='--preview';
  if(!slug(project)||!['show','run'].includes(verb)||tail.length&&!preview||verb==='show'&&preview) throw Error(help);
  const ctx=await hostContext(root);
  const request=async (action,generation)=>{
    const body=await ctx.request('/work/yolo/readiness',{v:1,action,project,...(generation?{generation}:{})},action==='run');
    const status=['in-flight','waiting-approval','refused','held','queued','saved','not-checked','preview','admitted','verified'];
    if(body.action!==action||body.project!==project||!id(body.epoch)||!status.includes(body.status)||typeof body.ready!=='boolean'||!text(body.name)||!['none','running','queued','waiting','landed','closed'].includes(body.work)||!(body.item===null||id(body.item))||!(body.activeRun===null||id(body.activeRun))||!(body.checkedAt===null||text(body.checkedAt))||!(body.reason===null||text(body.reason))||![body.surveyHead,body.savedHead].every(v=>v===null||sha(v))||!Array.isArray(body.needs)||!body.needs.every(text)||!Array.isArray(body.parts)||body.parts.length>16) bad();
    const parts=body.parts.map(({name,label,state,line,needed,blocks,action,item,pr})=>{if(!id(name)||!text(label)||!['done','doing','todo','pr','user'].includes(state)||!text(line)||typeof needed!=='boolean'||typeof blocks!=='boolean'||!(action===null||id(action))||!(item===null||id(item))||!safePR(pr))bad();return {name,label,state,line,needed,blocks,action,item,pr};});
    const links=body.links;
    const work=['open','project',project,'--section','readiness'];const waiting=['open','project',project,'--section','waiting'];
    const working=body.activeRun?['open','work','--section','working','--item',body.activeRun]:null;
    if(JSON.stringify(links?.work)!==JSON.stringify(work)||!(links.waiting===null||JSON.stringify(links.waiting)===JSON.stringify(waiting))||JSON.stringify(links.working)!==JSON.stringify(working)||!safePR(links.pr))bad();
    const result={ok:true,home:body.home,epoch:body.epoch,action,project,name:body.name,status:body.status,ready:body.ready,work:body.work,activeRun:body.activeRun,checkedAt:body.checkedAt,item:body.item,needs:body.needs,parts,links:{work,waiting:links.waiting,working,pr:links.pr},surveyHead:body.surveyHead,savedHead:body.savedHead,reason:body.reason};
    if(body.status==='preview'||body.status==='admitted'||body.status==='verified'){
      if(!uuid(body.generation)||!sha(body.head)||!text(body.branch)||!text(body.path))bad();
      Object.assign(result,{generation:body.generation,head:body.head,branch:body.branch,path:body.path});
      if(body.verifier!==undefined){if(body.verifier!=='offline')bad();result.verifier='offline';}
    }
    if(body.status==='preview') {if(!text(body.effect))bad();result.effect=body.effect;}
    if(action==='run') {
      if(body.status==='verified') {
        if(body.verifier!=='offline'||body.generation!==generation||body.queueKey!==null||!text(body.message))bad();
        Object.assign(result,{verifier:'offline',queueKey:null,message:body.message});
      } else {
        if(body.status!=='admitted'||body.generation!==generation||!id(body.queueKey)||body.queueKey!==`item:${project}:${body.item}`||!text(body.message))bad();
        Object.assign(result,{queueKey:body.queueKey,message:body.message});
      }
    }
    return result;
  };
  if(verb==='show'){output.write(`${JSON.stringify(await request('show'),null,2)}\n`);return 0;}
  const shown=await request('preview');
  if(preview||shown.status!=='preview'){output.write(`${JSON.stringify(shown,null,2)}\n`);return 0;}
  const admitted=await request('run',shown.generation);
  if(admitted.epoch!==shown.epoch||admitted.head!==shown.head||admitted.path!==shown.path||admitted.branch!==shown.branch)bad();
  output.write(`${JSON.stringify(admitted,null,2)}\n`);return 0;
}

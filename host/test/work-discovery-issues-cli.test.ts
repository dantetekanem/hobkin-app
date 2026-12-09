import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { execFile } from 'node:child_process'
import { mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chooseProject, dropProject, proposeProject, readMode, readProjects } from 'hobkin/src/cli/work/store.mjs'
import { WorkControl, type WorkControlSeat } from '../src/work-control.ts'
import { workControlHttp } from '../src/work-control-http.ts'
import { workInspectHttp } from '../src/work-inspect-http.ts'
import { temporaryDirectory } from './support.ts'

const entry=fileURLToPath(new URL('../../packages/hobkin/src/cli/main.mjs',import.meta.url))
test('public Work proposal and issue changes require exact live target and native consent; no ticks',async t=>{
  const root=temporaryDirectory(t), token='fixture-only-project-token'
  mkdirSync(join(root,'client'))
  const code=join(root,'api'), goal=join(root,'goal'), wait=join(root,'waiting')
  for(const folder of [code,goal,wait]) mkdirSync(folder)
  const droppedPath=join(root,'client','archive'), namesakePath=join(root,'other','archive')
  for(const folder of [droppedPath,namesakePath]) { mkdirSync(folder,{recursive:true}); writeFileSync(join(folder,'fixture.txt'),folder) }
  proposeProject(root,{slug:'archive',name:'Archive',path:droppedPath,level:'important'});dropProject(root,'archive')
  proposeProject(root,{slug:'archive-copy',name:'Archive',path:namesakePath,level:'important'});dropProject(root,'archive-copy')
  chooseProject(root,code,'important')
  // The native register path records goal kind; use its same store primitive here.
  ;(chooseProject as (root:string,path:string,level:string,now:undefined,options:{kind:'goal'})=>unknown)(root,goal,'important',undefined,{kind:'goal'})
  proposeProject(root,{name:'waiting',path:wait,level:'important'})
  let outlookCalls=0,starts=0
  let seat:WorkControlSeat={home:root,root,epoch:'fixture',director:{outlook:()=>{outlookCalls++;throw Error('must not plan or tick')},startExactNow:()=>{starts++;throw Error('must not start')}}}
  let approved=true,prompts=0,promptTexts:string[]=[],onConfirm=()=>{}
  const control=new WorkControl({capture:()=>seat,confirm:async(prompt)=>{prompts++;promptTexts.push(prompt);onConfirm();return approved}})
  const endpoint=workControlHttp(token,()=>seat,control)
  const inspect=workInspectHttp(token,()=>({home:root,dataRoot:root,epoch:seat.epoch,app:seat}))
  const host=createServer((req,res)=>{if(!endpoint(req,res)&&!inspect(req,res))res.writeHead(404).end()})
  await new Promise<void>(resolve=>host.listen(0,'127.0.0.1',resolve))
  t.after(()=>new Promise<void>(resolve=>host.close(()=>resolve())))
  writeFileSync(join(root,'client','host.json'),JSON.stringify({port:(host.address() as AddressInfo).port,token}),{mode:0o600})
  const run=(...words:string[])=>new Promise<{ok:boolean;stdout:string}>(resolve=>execFile(process.execPath,[entry,'work',...words,'--home',root],{cwd:root,timeout:15000,env:{HOME:root,HOBKIN_HOME:root,HOBKIN_TURN:'',PATH:process.env.PATH??''}},(err,stdout)=>resolve({ok:!err,stdout})))
  type ProjectRecord={slug:string;name?:string;path?:string;state?:string;issues?:string}
  const success=async<T>(...words:string[]):Promise<T>=>{const result=await run(...words);assert.ok(result.ok,result.stdout);return JSON.parse(result.stdout) as T}
  const projectSuccess=(...words:string[])=>success<{project:ProjectRecord}>(...words)
  const projectsSuccess=(...words:string[])=>success<{projects:ProjectRecord[]}>(...words)
  const project=(slug:string)=>(readProjects(root) as ProjectRecord[]).find(p=>p.slug===slug)!
  const tree=(directory:string):unknown[]=>readdirSync(directory).sort().map(name=>{
    const path=join(directory,name),info=statSync(path,{bigint:true})
    return info.isDirectory()?[name,'directory',info.mtimeNs.toString(),tree(path)]:[name,'file',info.mtimeNs.toString(),readFileSync(path,'base64')]
  })
  const droppedState=()=>({
    projects:(readProjects(root) as ProjectRecord[]).filter(p=>p.slug==='archive'||p.slug==='archive-copy').map(({slug,name,path,state})=>[slug,name,path,state]),
    work:tree(join(root,'work')),
    directories:[droppedPath,namesakePath].map(path=>({mtime:statSync(path,{bigint:true}).mtimeNs.toString(),files:readdirSync(path).sort().map(name=>[name,readFileSync(join(path,name),'utf8')])})),
  })
  assert.deepEqual(droppedState().projects,[['archive','Archive',droppedPath,'dropped'],['archive-copy','Archive',namesakePath,'dropped']])
  const beforeInspect=droppedState()
  assert.deepEqual((await projectsSuccess('discovery','list')).projects.filter(p=>p.slug==='archive'||p.slug==='archive-copy').map(({slug,state})=>[slug,state]),[['archive','dropped'],['archive-copy','dropped']])
  assert.deepEqual(droppedState(),beforeInspect,'discovery list is read-only')
  assert.deepEqual((await projectsSuccess('discovery','inspect','archive')).projects.map(({slug,state,path})=>[slug,state,path]),[['archive','dropped',droppedPath]])
  assert.deepEqual(droppedState(),beforeInspect,'inspecting the exact dropped slug does not write state or touch either same-name directory')
  assert.deepEqual((await projectsSuccess('discovery','inspect','archive-copy')).projects.map(({slug,state,path})=>[slug,state,path]),[['archive-copy','dropped',namesakePath]])
  assert.deepEqual(droppedState(),beforeInspect,'inspecting the other namesake also does not write state')
  assert.equal(prompts,0,'inspection and previews require no native confirmation')
  assert.equal((await projectSuccess('discovery','take','archive','--preview')).project.state,'dropped')
  assert.equal(project('archive').state,'dropped','preview does not retake the project')
  assert.equal(prompts,0)
  approved=false
  assert.equal((await run('discovery','take','archive')).ok,false,'a declined native confirmation refuses the retake')
  assert.equal(prompts,1);assert.ok(promptTexts[0]!.includes(droppedPath))
  assert.deepEqual(droppedState(),beforeInspect,'declining leaves project state and both project directories unchanged')
  approved=true
  assert.equal((await projectSuccess('discovery','take','archive','--preview')).project.state,'dropped')
  assert.equal((await projectSuccess('discovery','take','archive')).project.state,'chosen')
  assert.equal(prompts,2,'the exact state change is guarded by native confirmation')
  assert.ok(promptTexts[1]!.includes(droppedPath))
  assert.equal(project('archive').state,'chosen')
  assert.equal(project('archive-copy').state,'dropped','the same-name project is not retaken')
  assert.deepEqual(droppedState().directories,beforeInspect.directories,'retaking changes only project state, not either directory')
  assert.deepEqual([outlookCalls,starts],[0,0],'discovery inspection and retake trigger no Work tick or worker')
  const promptsBeforeSkipped=prompts
  assert.equal((await projectSuccess('discovery','take','waiting','--preview')).project.state,'proposed')
  assert.equal(project('waiting').state,'proposed');assert.equal(prompts,promptsBeforeSkipped)
  approved=false
  assert.equal((await run('discovery','take','waiting')).ok,false)
  assert.equal(project('waiting').state,'proposed')
  approved=true
  assert.equal((await projectSuccess('discovery','skip','waiting')).project.state,'skipped')
  assert.equal(project('waiting').state,'skipped')
  assert.equal((await projectSuccess('discovery','take','waiting')).project.state,'chosen')
  assert.equal(project('waiting').state,'chosen')
  assert.equal((await projectSuccess('issues','api','labeled','--preview')).project.issues,'off')
  assert.equal((await run('issues','ap','all')).ok,false)
  assert.equal((await run('issues','goal','labeled')).ok,false)
  assert.equal(project('goal').issues,undefined)
  onConfirm=()=>{renameSync(code,`${code}-old`);mkdirSync(code)}
  assert.equal((await run('issues','api','all')).ok,false)
  assert.equal(project('api').issues,undefined)
  onConfirm=()=>{seat={...seat,epoch:'replaced'}}
  assert.equal((await run('issues','api','all')).ok,false)
  onConfirm=()=>{}
  assert.equal((await projectSuccess('issues','api','labeled')).project.issues,'labeled')
  assert.equal(project('api').issues,'labeled')
  assert.equal((await projectSuccess('issues','api','off')).project.issues,'off')
  assert.equal(project('api').issues,'off');assert.equal(readMode(root).enabled,false)
  assert.deepEqual([outlookCalls,starts],[0,0],'the fixture never plans or starts Work')
})

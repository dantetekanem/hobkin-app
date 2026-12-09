import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { execFile } from 'node:child_process'
import { mkdirSync, writeFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chooseProject, proposeProject, updateItem } from 'hobkin/src/cli/work/store.mjs'
import * as store from 'hobkin/src/cli/work/store.mjs'
import * as yoloRuntime from 'hobkin/src/cli/work/yolo.mjs'
const {writeMode}=store as unknown as {writeMode:(root:string,change:object)=>unknown}
const {recordReadiness}=yoloRuntime as unknown as {recordReadiness:(root:string,slug:string,parts:object)=>unknown}
import { inspectReadiness, admitReadiness } from '../../packages/hobkin/src/cli/work/yolo-readiness-access.mjs'
import { workYoloReadinessHttp } from '../src/work-yolo-readiness-http.ts'
import { temporaryDirectory } from './support.ts'

const entry=fileURLToPath(new URL('../../packages/hobkin/src/cli/main.mjs',import.meta.url))
test('actual CLI readiness reads, previews and confirms one exact checkout; native queue admission only',async t=>{
  const root=temporaryDirectory(t),token='fixture-only-readiness-token',api=join(root,'api'),copy=join(root,'namesake')
  for(const path of [join(root,'client'),api,copy]) mkdirSync(path)
  proposeProject(root,{slug:'api',name:'Service',path:api,level:'important'});chooseProject(root,'api','important')
  proposeProject(root,{slug:'copy',name:'Service',path:copy,level:'important'});chooseProject(root,'copy','important')
  writeFileSync(join(root,'work','mode.json'),JSON.stringify({enabled:true,yolo:{on:false},machinesLook:false}))
  let head='a'.repeat(40),accepted=false,prompts=0,admissions=0,onConfirm=()=>{}
  const seat={home:root,dataRoot:root,epoch:'fixture',app:{}}
  const endpoint=workYoloReadinessHttp(token,()=>seat,async prompt=>{assert.ok(prompt.includes(api));assert.ok(prompt.includes(head));prompts++;onConfirm();return accepted},{inspect:inspectReadiness,head:async()=>({branch:'main',head}),admit:(root,project)=>{admissions++;return admitReadiness(root,project)}})
  const host=createServer((req,res)=>{if(!endpoint(req,res))res.writeHead(404).end()})
  await new Promise<void>(resolve=>host.listen(0,'127.0.0.1',resolve))
  t.after(()=>new Promise<void>(resolve=>host.close(()=>resolve())))
  writeFileSync(join(root,'client','host.json'),JSON.stringify({port:(host.address() as AddressInfo).port,token}),{mode:0o600})
  const run=(...words:string[])=>new Promise<{ok:boolean;stdout:string;stderr:string}>(resolve=>execFile(process.execPath,[entry,'work','yolo','readiness',...words,'--home',root],{cwd:root,timeout:15000,env:{HOME:root,HOBKIN_HOME:root,HOBKIN_TURN:'',PATH:process.env.PATH??''}},(err,stdout,stderr)=>resolve({ok:!err,stdout,stderr})))
  const success=async(...words:string[])=>{const result=await run(...words);assert.ok(result.ok,result.stderr);return JSON.parse(result.stdout)}
  const state=()=>inspectReadiness(root,'api')?.result
  assert.equal((await success('show','api')).status,'not-checked')
  assert.equal((await success('run','api','--preview')).head,head)
  const other=await success('run','copy','--preview');assert.equal(other.path,copy);assert.equal(other.project,'copy')
  assert.equal(state()?.item,null);assert.equal(prompts,0);assert.equal(admissions,0)
  assert.equal((await run('run','api')).ok,false);assert.equal(state()?.item,null)
  accepted=true;onConfirm=()=>{head='b'.repeat(40)}
  assert.equal((await run('run','api')).ok,false);assert.equal(admissions,0)
  onConfirm=()=>{renameSync(api,`${api}-old`);mkdirSync(api)}
  assert.equal((await run('run','api')).ok,false);assert.equal(admissions,0)
  onConfirm=()=>{}
  const admitted=await success('run','api');assert.equal(admitted.status,'admitted');assert.equal(admitted.head,head);assert.equal(admitted.queueKey,`item:api:${admitted.item}`)
  assert.equal(inspectReadiness(root,'copy')?.result.item,null)
  assert.equal(admissions,1);assert.equal(state()?.item,admitted.item)
  assert.equal((await success('show','api')).status,'queued')
  writeFileSync(join(root,'runtime.lock'),'fixture owner')
  writeFileSync(join(root,'work','owner.json'),JSON.stringify({running:[{id:'fixture-run',slug:'api',item:admitted.item}]}))
  const running=await success('run','api');assert.equal(running.status,'in-flight');assert.equal(running.activeRun,'fixture-run');assert.deepEqual(running.links.working,['open','work','--section','working','--item','fixture-run']);assert.equal(admissions,1)
  writeFileSync(join(root,'work','owner.json'),JSON.stringify({running:[]}))
  updateItem(root,'api',admitted.item,{state:'doing'})
  recordReadiness(root,'api',Object.fromEntries(['tests','errors','slowQueries','performance','logs','alerts','rollback','deploy'].map(name=>[name,{ready:true,how:`Fixture evidence for ${name}.`}])))
  updateItem(root,'api',admitted.item,{state:'branch',pr:'https://github.com/example/fixture/pull/1'})
  const waiting=await success('run','api');assert.equal(waiting.status,'waiting-approval');assert.equal(waiting.links.pr,'https://github.com/example/fixture/pull/1');assert.equal(admissions,1)
  updateItem(root,'api',admitted.item,{state:'done'})
  const saved=await success('show','api');assert.equal(saved.status,'saved');assert.ok(saved.checkedAt);assert.equal(saved.savedHead,null);assert.ok(saved.parts.find((part:{name:string})=>part.name==='tests').line.includes('Fixture evidence'))
  const rechecked=await success('run','api');assert.equal(rechecked.status,'admitted');assert.equal(rechecked.item,admitted.item);assert.equal(rechecked.savedHead,null);assert.equal(admissions,2)
  writeMode(root,{enabled:false})
  assert.equal((await success('show','api')).status,'held')
  const held=await success('run','api','--preview');assert.equal(held.status,'preview');assert.equal(held.reason,'work mode is off');assert.equal(admissions,2)
  const queuedWhileHeld=await success('run','api');assert.equal(queuedWhileHeld.status,'admitted');assert.equal(queuedWhileHeld.work,'queued');assert.equal(queuedWhileHeld.reason,'work mode is off');assert.equal(admissions,3)
})

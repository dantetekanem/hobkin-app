import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { test } from 'node:test'
import { chooseProject, readMode } from 'hobkin/src/cli/work/store.mjs'
// @ts-expect-error The test seeds the canonical runtime store; no host declaration for this internal setter.
import { writeMode, chooseProject as runtimeChoose, readItems } from '../../packages/hobkin/src/cli/work/store.mjs'
import { temporaryDirectory } from './support.ts'
import { workYoloSettingsHttp } from '../src/work-yolo-settings-http.ts'
// @ts-expect-error JavaScript command parser has no ambient host declaration.
import { parseYoloSettings } from '../../packages/hobkin/src/cli/work/yolo-settings-command.mjs'

const token = 'dummy-yolo-settings-secret-not-real'
function fake(handler: ReturnType<typeof workYoloSettingsHttp>, home: string, body: object, headers: object = {}) {
  return new Promise<{status:number;body:any}>(resolve => {
    const req = Object.assign(new EventEmitter(), { url:'/work/yolo-settings', method:'POST', socket:{localPort:4321,remoteAddress:'127.0.0.1'},headers:{host:'127.0.0.1:4321',authorization:`Bearer ${token}`,'content-type':'application/json','x-hobkin-home':encodeURIComponent(home),...headers} })
    const response = Object.assign(new EventEmitter(), {status:0,destroyed:false,writableEnded:false,writeHead(status:number){this.status=status;return this},end(text:string){this.writableEnded=true;resolve({status:this.status,body:JSON.parse(text)});return this}})
    assert.equal(handler(req as unknown as IncomingMessage,response as unknown as ServerResponse),true)
    req.emit('data',Buffer.from(JSON.stringify(body)));req.emit('end')
  })
}
function home(t: Parameters<typeof temporaryDirectory>[0]) {
  const root = temporaryDirectory(t)
  for (const name of ['api','web']) { const dir=join(root,'checkouts',name);mkdirSync(dir,{recursive:true});chooseProject(root,dir,'important') }
  const seat={home:root,dataRoot:root,epoch:'test-epoch',app:{}}
  return {root,seat}
}

test('typed settings preview, exact native approval and override removal preserve other values',async t=>{
  const {root,seat}=home(t)
  writeMode(root,{yolo:{rate:8.4,rules:{mostAreas:3},unrelated:'keep'},reviewPulls:'mine',yoloProjectRules:{api:{mostLines:42},web:{mostAreas:5}}})
  let prompts=0,lastPrompt=''
  const handler=workYoloSettingsHttp(token,()=>seat,async prompt=>{prompts++;lastPrompt=prompt;return true})
  const call=(body:object)=>fake(handler,root,body)
  const raw=readMode(root)
  const show=await call({action:'show',project:'api'})
  assert.equal(show.body.shown.current.rules.lowestRate,8.4)
  assert.equal(show.body.shown.current.rules.mostLines,42)
  assert.deepEqual(show.body.shown.current.overrides,['mostLines'])
  const proposal={action:'inherit',project:'api',key:'mostLines'}
  const preview=(await call(proposal)).body
  assert.equal(preview.status,'preview')
  assert.deepEqual(preview.diff[0].before,{value:42,override:true})
  assert.deepEqual(preview.diff[0].after,{value:300,override:false})
  assert.deepEqual(readMode(root),raw);assert.equal(prompts,0)
  const applied=await call({...proposal,confirm:preview.version})
  assert.equal(applied.status,200);assert.equal(applied.body.status,'applied');assert.equal(prompts,1)
  assert.match(lastPrompt,/42/);assert.match(lastPrompt,/300/);assert.match(lastPrompt,/api/)
  const after=readMode(root)
  assert.deepEqual(after.yolo,raw.yolo);assert.equal(after.reviewPulls,'mine')
  assert.deepEqual(after.yoloProjectRules,{api:{},web:{mostAreas:5}})
  assert.equal((await call({...proposal,confirm:preview.version})).body.error.code,'stale')
  const global={action:'propose',project:null,key:'lowestRate',value:8.7}
  const p=(await call(global)).body
  assert.equal(p.diff.length,3)
  assert.equal((await call({...global,confirm:p.version})).body.status,'applied')
  assert.equal((await call({action:'show',project:'api'})).body.shown.current.rules.lowestRate,8.7)
  assert.equal((await call({action:'propose',project:'api',key:'reviewPulls',value:'both'})).status,400)
  assert.equal((await call({action:'propose',project:null,key:'arbitrary',value:'yes'})).status,400)
  assert.equal((await call({action:'propose',project:null,key:'lowestRate',value:11})).status,400)
  assert.equal((await call({action:'propose',project:null,key:'disabledTests',value:true})).status,400)
})

test('denial, replay, changed effective config during confirm and different home are refused; no switch changes',async t=>{
  const {root,seat}=home(t)
  let mode:'deny'|'change'|'allow'='deny',prompts=0
  const handler=workYoloSettingsHttp(token,()=>seat,async()=>{prompts++;if(mode==='change')writeMode(root,{yolo:{rate:9}});return mode!=='deny'})
  const call=(body:object)=>fake(handler,root,body)
  const request={action:'switch',project:'api',on:false}
  let preview=(await call(request)).body
  assert.equal(preview.diff[0].before.on,true);assert.equal(preview.diff[0].before.effectiveOn,false)
  assert.equal((await call({...request,confirm:preview.version})).body.error.code,'cancelled')
  assert.equal((await call({...request,confirm:preview.version})).body.error.code,'stale')
  preview=(await call(request)).body
  mode='change';assert.equal((await call({...request,confirm:preview.version})).body.error.code,'stale')
  assert.equal(prompts,2);assert.equal(readMode(root).yoloProjects,undefined)
  mode='allow';preview=(await call(request)).body
  assert.equal((await fake(handler,'wrong-home',{...request,confirm:preview.version})).status,409)
  seat.epoch='new-epoch'
  assert.equal((await call({...request,confirm:preview.version})).body.error.code,'stale')
  preview=(await call(request)).body
  assert.equal((await call({...request,confirm:preview.version})).body.status,'applied')
  assert.deepEqual(readMode(root).yoloProjects,{api:false,web:true})
  assert.equal(readMode(root).enabled,false)
  assert.equal((await fake(handler,root,{action:'show',project:null},{origin:'https://example.com'})).status,403)
})

test('unavailable native confirmation offers the exact control without issuing authority; closed CLI grammar',async t=>{
  const {root,seat}=home(t)
  const handler=workYoloSettingsHttp(token,()=>seat)
  const p=await fake(handler,root,{action:'switch',project:null,on:true})
  assert.equal(p.body.status,'handoff');assert.match(p.body.handoff,/main switch/);assert.equal(p.body.version,undefined)
  assert.deepEqual(parseYoloSettings(['yolo','settings','propose','mostLines','unlimited','--project','api']),{action:'propose',project:'api',key:'mostLines',value:null})
  assert.deepEqual(parseYoloSettings(['yolo','propose','off']),{action:'switch',project:null,on:false})
  assert.throws(()=>parseYoloSettings(['yolo','settings','inherit','tries','--project','web']))
  assert.throws(()=>parseYoloSettings(['yolo','settings','propose','unknown','true']))
  assert.throws(()=>parseYoloSettings(['yolo','propose','on','--project','api','--project','web']))
  assert.equal(parseYoloSettings(['yolo']),null)
})

test('global arm preview names the native readiness filing; goal projects cannot set YOLO',async t=>{
  const {root,seat}=home(t)
  const goal=join(root,'checkouts','plan');mkdirSync(goal,{recursive:true});runtimeChoose(root,goal,'important',Date.now(),{kind:'goal'})
  let prompts=0
  const handler=workYoloSettingsHttp(token,()=>seat,async()=>{prompts++;return true})
  const call=(body:object)=>fake(handler,root,body)
  const goalShow=(await call({action:'show',project:'plan'})).body
  assert.equal(goalShow.shown.current.eligible,false)
  assert.equal((await call({action:'switch',project:'plan',on:true})).body.status,'unsupported')
  assert.equal((await call({action:'propose',project:'plan',key:'mostLines',value:null})).body.status,'unsupported')
  const request={action:'switch',project:null,on:true}
  let preview=(await call(request)).body
  assert.match(preview.effect,/File readiness work for \["api","web"\]/)
  assert.equal(preview.diff.length,3)
  assert.equal(readItems(root,'api').length,0);assert.equal(prompts,0)
  assert.equal((await call({...request,on:false,confirm:preview.version})).body.error.code,'stale')
  assert.equal((await call({...request,confirm:preview.version})).body.error.code,'stale')
  preview=(await call(request)).body
  assert.equal((await call({...request,confirm:preview.version})).body.status,'applied')
  assert.equal(prompts,1);assert.equal(readMode(root).enabled,false)
  assert.equal((await call({action:'show',project:null})).body.shown.globalOn,true)
  assert.equal(readItems(root,'api').length,1);assert.equal(readItems(root,'web').length,1);assert.equal(readItems(root,'plan').length,0)
})

test('every rule is available through its native type; maintenance settings stay global',async t=>{
  const {root,seat}=home(t)
  const handler=workYoloSettingsHttp(token,()=>seat,async()=>{throw Error('No prompt in preview')})
  const call=(body:object)=>fake(handler,root,body)
  const original=readMode(root)
  const values: Record<string,unknown>={testsPass:true,wayBackKnown:true,noModelBreaks:true,brokenModelFixMayMerge:false,holdAfterRegression:true,mergePulls:false,mergeWhenChecksUnlisted:false,lowestRate:8.5,floorCoverage:6,floorProof:6,floorSafety:9,floorVisibility:8,floorRollback:8,kinds:['bug-fix'],mostLines:null,mostAreas:1,deletedTestsMayMerge:false,oneWayUndoMayMerge:false,earlierBranchesMayMerge:false,leftNoteMayMerge:false,askPaths:['auth'],mergesAPass:2,keptCurrent:null,tries:4,reviewPulls:'mine'}
  const globalOnly=['keptCurrent','tries','reviewPulls']
  for(const [key,value] of Object.entries(values)) {
    const p=await call({action:'propose',project:globalOnly.includes(key)?null:'api',key,value})
    assert.equal(p.status,200,key)
    assert.ok(['preview','handoff'].includes(p.body.status),key)
    assert.deepEqual(p.body.diff[0].after.value,value,key)
    if(globalOnly.includes(key)) assert.equal((await call({action:'propose',project:'api',key,value})).status,400,key)
  }
  assert.deepEqual(Object.keys((await call({action:'show',project:null})).body.shown.current.rules).sort(),Object.keys(values).sort())
  assert.deepEqual(readMode(root),original)
})

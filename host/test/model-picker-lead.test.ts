import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { lstatSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'bun:test'
import { catalogView, validModelControlRequest } from 'hobkin/src/cli/model-controls.mjs'
import type { HobkinApplication, MainSession } from 'hobkin/src/cli/application.mjs'
import { initialize, atomicJson, loadConfig } from 'hobkin/src/cli/config.mjs'
import type { ModelsState } from '#shared/protocol/models.ts'
import { HomeOwner } from '../src/owner.ts'
import { whyNotUsable } from '../src/main-model.ts'
import { modelControlsHttp, type ControlRequest } from '../src/model-controls-http.ts'

// This is the B33 lead write's native selectModel seam, not a started host or Pi session.
// The fixture has no provider transport, no process, no credentials and no prompt method.
test('guarded lead handoff saves and verifies native main selection using only injected inert catalog/apply', async()=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),'hobkin-picker-lead-')))
  try {
    const config=initialize(root,{cwd:root}), path=join(root,'config.json')
    config.main.model='fixture/old';config.main.effort='off'
    atomicJson(path,config)
    const model={provider:'fixture',id:'new',reasoning:false}
    const runtime={getModel:(provider:string,id:string)=>provider===model.provider&&id===model.id?model:undefined,hasConfiguredAuth:()=>true}
    const catalog:ModelsState={providers:[{id:'fixture',name:'Inert fixture',connected:true}],models:[{id:'new',provider:'fixture',name:'Replacement',thinking:['off'],contextWindow:null}]}
    let calls=0, verified=true, active={model:'fixture/old',effort:'off'}, epoch='admitted'
    let catalogRead:()=>void=()=>{}
    const session={modelCatalog:async()=>{catalogRead();return runtime},apply:async(choice:unknown)=>{
      calls++;assert.deepEqual(choice,{model,effort:'off'})
      if(verified)active={model:'fixture/new',effort:'off'}
      return {...active}
    }} as unknown as MainSession
    const application={config:structuredClone(config),runtime:{main:session},refresh:async()=>{}} as unknown as HobkinApplication
    const owner=new HomeOwner({root,real:false,live:false,onChange(){},onSessionEvent(){}})
    // No HomeOwner.start/open invocation. Attach only the inert native-session boundary.
    Object.assign(owner,{app:application,main:session})
    const stamp=()=>{const s=lstatSync(path,{bigint:true});return createHash('sha256').update(`${s.dev}:${s.ino}:${s.mtimeNs}:${s.ctimeNs}:`).update(readFileSync(path)).digest('hex')}
    const overrides={claudeCode:{},antigravity:{}}
    const observe=async()=>({saved:(await owner.guardedTiers()).lead,version:createHash('sha256').update(JSON.stringify([(await owner.guardedTiers()).sourceVersion,overrides])).digest('hex'),...catalogView(catalog,'Replacement'),stamp:stamp()})
    let approved=false, confirmations=0
    // The actual B33 transport/confirmation gate is invoked on inert in-memory request and
    // response emitters. The runner mirrors the B33 host's native lead branch; never bind a port.
    const token='synthetic-only', handler=modelControlsHttp(token,()=>({home:root,dataRoot:root,epoch}),async(request,guard)=>{
      const current=await observe()
      if(request.kind==='models.list')return {savedLead:current.saved,activeLead:active,version:current.version,...catalogView(catalog,request.search)}
      if(current.version!==request.version)return {status:'stale'}
      if(!request.model||whyNotUsable(catalog,request.model,request.effort))return {status:'unsupported'}
      const selected=await owner.selectModel(request.model,request.effort,()=>{guard();if(stamp()!==current.stamp)throw Error('stale')})
      return {status:selected.applied?'saved':'partial',savedLead:{model:selected.model,effort:selected.effort},activeLead:active,activeVerified:selected.applied}
    },async()=>{confirmations++;return approved})
    const call=(action:ControlRequest)=>new Promise<{status:number;body:Record<string,unknown>}>(resolve=>{
      assert.equal(validModelControlRequest(action),true)
      const request=Object.assign(new EventEmitter(),{url:'/model-controls',method:'POST',headers:{host:'127.0.0.1:12345',authorization:`Bearer ${token}`,'x-hobkin-home':encodeURIComponent(root),'x-hobkin-data-root':encodeURIComponent(root),'content-type':'application/json'},socket:{localPort:12345,remoteAddress:'127.0.0.1'}})
      let status=0
      const response=Object.assign(new EventEmitter(),{writableEnded:false,destroyed:false,writeHead(code:number){status=code;return this},end(text:string){this.writableEnded=true;resolve({status,body:JSON.parse(text)});response.emit('close')}})
      assert.equal(handler(request as unknown as IncomingMessage,response as unknown as ServerResponse),true)
      request.emit('data',Buffer.from(JSON.stringify(action)));request.emit('end')
    })
    const listing=await call({kind:'models.list',search:'Replacement'});assert.equal(listing.status,200);assert.equal(confirmations,0)
    assert.deepEqual(listing.body.models,[{id:'fixture/new',name:'Replacement',efforts:['off']}]);assert.deepEqual(listing.body.savedLead,{model:'fixture/old',effort:'off'})
    const request={kind:'models.select',model:'fixture/new',effort:'off',version:String(listing.body.version)}
    assert.deepEqual((await call(request)).body,{ok:false,code:'declined'});assert.equal(confirmations,1);assert.equal(calls,0);assert.equal(loadConfig(root).main.model,'fixture/old')
    approved=true;catalogRead=()=>{epoch='replacement'}
    assert.equal((await call(request)).status,409);assert.equal(calls,0);assert.equal(loadConfig(root).main.model,'fixture/old')
    catalogRead=()=>{}
    assert.deepEqual((await call(request)).body,{ok:true,kind:'models.select',status:'saved',savedLead:{model:'fixture/new',effort:'off'},activeLead:{model:'fixture/new',effort:'off'},activeVerified:true})
    assert.deepEqual((await owner.guardedTiers()).lead,active);assert.equal(loadConfig(root).main.model,'fixture/new');assert.equal(calls,1)
    assert.equal((await call(request)).body.status,'stale');assert.equal(calls,1)
    // A later saved write need not verify the active conversation. Preserve partial result instead of claiming applied.
    verified=false;active={model:'fixture/old',effort:'off'}
    const fresh=await call({kind:'models.list'})
    assert.deepEqual((await call({...request,version:String(fresh.body.version)})).body,{ok:true,kind:'models.select',status:'partial',savedLead:{model:'fixture/new',effort:'off'},activeLead:{model:'fixture/old',effort:'off'},activeVerified:false})
    assert.equal(loadConfig(root).main.model,'fixture/new');assert.equal(active.model,'fixture/old');assert.equal(calls,2)
  } finally {rmSync(root,{recursive:true,force:true})}
})

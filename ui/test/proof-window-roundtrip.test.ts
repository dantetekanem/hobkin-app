import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { mock } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { DEV_UI_ORIGIN } from '../../host/src/access.ts'
import { afterTest, hostFor, temporaryDirectory } from '../../host/test/support.ts'
import { HostConnection, type SocketLike } from '../src/lib/host/connection.ts'
import { applyHostMessage, applyLink, initialHostState, isLive } from '../src/lib/host/state.ts'
import { mountedPage } from './mounted-page-fixture.ts'
import { sampleRun } from '../src/features/proofs/sample.ts'
import type { ProofRun } from '#shared/protocol/proofs.ts'
import { keptOf, nameSiblings, useProofMemory } from '../src/features/proofs/kept.ts'
import { proofOwner } from '../src/features/proofs/ended-runs.ts'
import { qualifiedState } from '../src/features/proofs/graph/drive-selection.ts'
import { failuresOf } from '../src/features/proofs/failures.ts'

mock.module('@/app/theme.ts', () => ({ useTheme: () => 'light' }))
const {RunView}=await import('../src/features/proofs/run/RunView.tsx')
const {GraphView}=await import('../src/features/proofs/graph/GraphView.tsx')
const {MathView}=await import('../src/features/proofs/math/MathView.tsx')
const {ModelPosition}=await import('../src/features/proofs/ProofParts.tsx')
const {bindProofWindow}=await import('../src/features/proofs/proof-window.ts')

const cli=fileURLToPath(new URL('../../packages/hobkin/src/cli/main.mjs',import.meta.url))
const first={...sampleRun('broken'),id:'20261120-103000-workitem-ab12'}
const second={...sampleRun('proofFails'),id:'20261120-103001-other-cd34'}
const checking={...sampleRun('checking'),id:'20261120-103002-working-ef56',graph:undefined,trace:undefined,proof:undefined,definitions:[]}
const absent='20261120-103003-nothing-gh78'

/** Production controls generate the evidence. Only paint/scroll is simulated; the host, CLI,
 * socket adapter, request guard, actual proof-route and kept selection logic run unchanged. */
// It runs the real CLI again and again, one after another, and nearly all of its time is those runs. On a busy Mac they take
// longer than 30 seconds, so it has the time CI gives a test.
test('public CLI opens exact native proof parts and failures without a check, and Back returns', {timeout:120000}, async t=>{
  const temp=temporaryDirectory(t), home=join(temp,'home')
  mkdirSync(home)
  for (const model of [first,second,checking]) {
    const folder=join(home,'proofs',model.id)
    mkdirSync(folder,{recursive:true})
    if (model===checking) writeFileSync(join(folder,'events.jsonl'),JSON.stringify({type:'start',at:new Date().toISOString(),spec:model.spec,project:model.project,tool:model.tool,workers:model.workers})+'\n')
    else writeFileSync(join(folder,'result.json'),JSON.stringify(model))
  }
  const proofBytes=()=>readdirSync(join(home,'proofs')).sort().map(id=>[id,...readdirSync(join(home,'proofs',id)).sort().map(file=>[file,readFileSync(join(home,'proofs',id,file),'utf8')])])
  const before=proofBytes()
  const host=await hostFor(t,{root:home,integrationFolder:[],keychain:false,scripted:{reply:()=>({text:'Fixture'})}})
  const address=JSON.parse(readFileSync(join(home,'client','host.json'),'utf8'))
  const page=mountedPage()
  const prevObserver=Object.getOwnPropertyDescriptor(globalThis,'MutationObserver'), prevLocation=Object.getOwnPropertyDescriptor(globalThis,'location')
  Object.defineProperty(globalThis,'MutationObserver',{configurable:true,value:page.Observer})
  if(!prevLocation)Object.defineProperty(globalThis,'location',{configurable:true,value:{search:''}})
  afterTest(t,()=>{if(prevObserver)Object.defineProperty(globalThis,'MutationObserver',prevObserver);else Reflect.deleteProperty(globalThis,'MutationObserver');if(!prevLocation)Reflect.deleteProperty(globalThis,'location')})
  const {createMountedUiDrive}=await import('../src/app/ui-drive-window.ts')
  const {useView}=await import('../src/app/view-store.ts')
  const {useSetup}=await import('../src/features/onboarding/store.ts')
  const {useTour}=await import('../src/features/tour/store.ts')
  const {useVoice}=await import('../src/features/voice/store.ts')
  const {hostStore}=await import('../src/lib/host/client.ts')
  const old=[useView.getState(),useSetup.getState(),useTour.getState(),useVoice.getState(),hostStore.getState()] as const
  afterTest(t,()=>{useView.setState(old[0]);useSetup.setState(old[1]);useTour.setState(old[2]);useVoice.setState(old[3]);hostStore.setState(old[4],true)})
  useView.setState({screen:'home',openProof:null,spotlight:false,veil:null,trail:[]})
  useSetup.setState({open:false});useTour.setState({open:false});useVoice.setState({open:false})
  const runs=new Map<string,ProofRun>()
  let unbind: (()=>void)|undefined
  let root: ReturnType<typeof page.mark>|undefined
  let paintId:string|undefined
  function paint(){
    const {screen,openProof}=useView.getState()
    if(screen!=='proof'){
      if(page.mounted()!==screen)page.mount(screen)
      paintId=undefined;unbind?.();root=undefined;return
    }
    const run=runs.get(openProof ?? '')
    if(paintId!==openProof || page.mounted()!=='proof'){
      unbind?.()
      if(page.mounted()!=='proof')page.mount('proof',run?.id)
      else if(page.content().firstElementChild)page.content().firstElementChild!.attrs.set('data-ui-drive-selection',run?.id??'')
      root ??= page.mark('proof-root','region',{'data-proof-page':''})
      paintId=openProof??undefined
      if(run)unbind=bindProofWindow(root as unknown as HTMLElement,{run,complete:run.outcome!=='checking',owner:proofOwner(hostStore.getState().home,hostStore.getState().epoch)})
    }
    if(!root||!run)return
    root.selectors.clear()
    const tab=keptOf(run.id).tab
    const initial=useProofMemory.getInitialState().runs
    // SSR reads the store's server snapshot. Seed only the requested run for this simulated paint.
    initial[run.id]=keptOf(run.id)
    const html=tab==='run'?renderToStaticMarkup(createElement(RunView,{run,zone:'UTC',onTab() {},onCode:null})):tab==='graph'?renderToStaticMarkup(createElement(GraphView,{run})):renderToStaticMarkup(createElement(MathView,{run,complete:true}))
    delete initial[run.id]
    const headerHtml=renderToStaticMarkup(createElement(ModelPosition,{run,siblings:useProofMemory.getState().siblings.includes(run.id)?useProofMemory.getState().siblings:[run.id],onMove(){}}))
    const part=page.element()
    root.selectors.set(`[data-proof-drive-part="${tab}"]`,part)
    const tag=(attribute:string, markup=html)=>markup.match(new RegExp(`<[^>]+ ${attribute}(?:="[^"]*")?[^>]*>`))?.[0]
    const fixtureNode=(match:string)=>{
      const node=Object.assign(page.element(),{scrollIntoView:()=>{},value:match.match(/(?:^| )value="([^"]*)"/)?.[1]??''})
      for(const [,name,value] of match.matchAll(/(data-[\w-]+)="([^"]*)"/g))node.dataset[name!.slice(5).replace(/-([a-z])/g,(_,char:string)=>char.toUpperCase())]=value!
      for(const [,name,value] of match.matchAll(/(aria-[\w-]+)="([^"]*)"/g))node.attrs.set(name!,value!)
      node.disabled=/\sdisabled(?:="[^"]*")?[ >]/.test(match)
      return node
    }
    const marker=(attribute:string,selector:string)=>{
      const match=tag(attribute);if(!match)return
      const node=fixtureNode(match)
      part.selectors.set(selector,node);root!.selectors.set(selector,node)
      return node
    }
    const header=tag('data-proof-model-position',headerHtml)
    if(header){
      const position=fixtureNode(header)
      root.selectors.set('[data-proof-model-position]',position)
      for(const direction of ['previous','next']){
        const match=headerHtml.match(new RegExp('<button[^>]+data-proof-adjacent="'+direction+'"[^>]*>'))?.[0]
        if(match)position.selectors.set(`[data-proof-adjacent="${direction}"]`,fixtureNode(match))
      }
    }
    if(tab==='run')marker('data-proof-part','[data-proof-part="run"]')
    else if(tab==='graph'){
      const graph=marker('data-proof-graph-run','[data-proof-graph-run]')
      for(const attribute of ['data-proof-graph-lens','data-proof-search','data-proof-graph-state']) {
        const match=tag(attribute)
        if(!graph||!match)continue
        const node=fixtureNode(match)
        if(attribute==='data-proof-graph-state') node.textContent=html.match(/<p[^>]+data-proof-graph-state="[^"]*"[^>]*>([^<]+)<\/p>/)?.[1]
        graph.selectors.set(`[${attribute}]`,node)
      }
      marker('data-proof-graph-inspector','[data-proof-graph-inspector]')
    }else{
      const math=marker('data-math-run','[data-math-run]')
      if(math){
        root.selectors.set(`[data-math-run="${run.id}"]`,math)
        for(const mode of ['math','words','both']) {
          const match=html.match(new RegExp('<[^>]+(?=[^>]*data-value="'+mode+'")(?=[^>]*aria-checked="true")[^>]*>'))?.[0]
          if(match)math.selectors.set(`[role="radiogroup"][aria-label="How to read it"] [role="radio"][data-value="${mode}"]`,fixtureNode(match))
        }
        for(const expanded of ['true','false']){
          const match=html.match(new RegExp('<button[^>]+aria-expanded="'+expanded+'"[^>]*>'))?.[0]
          if(match){const toggle=fixtureNode(match);toggle.textContent=html.match(new RegExp('<button[^>]+aria-expanded="'+expanded+'"[^>]*>([\\s\\S]*?)<\\/button>'))?.[1]?.replace(/<[^>]*>/g,'').trim();math.selectors.set('button[aria-expanded]',toggle)}
        }
      }
      marker('data-math-step-detail','[data-math-step-detail]')
      const selected=html.match(/<[^>]+(?:aria-pressed="true"[^>]+data-block="[^"]+"|data-block="[^"]+"[^>]+aria-pressed="true")[^>]*>/)?.[0]
      if(selected){const node=Object.assign(page.element(),{scrollIntoView:()=>{}});node.dataset.block=selected.match(/data-block="([^"]+)"/)![1]!;part.selectors.set('[data-block][aria-pressed="true"]',node);root!.selectors.set('[data-block][aria-pressed="true"]',node)}
    }
  }
  // The renderer commits after the route change, as the real page does, rather than attesting intent.
  let pending=false
  const schedule=()=>{if(!pending){pending=true;queueMicrotask(()=>{pending=false;paint()})}}
  const stop=useView.subscribe(schedule), stopMemory=useProofMemory.subscribe(schedule)
  afterTest(t,()=>{stop();stopMemory();unbind?.()})
  let state=initialHostState
  let ready!:()=>void
  const live=new Promise<void>(r=>{ready=r})
  const connected=()=>{if(isLive(state)&&state.snapshotReady&&state.snapshot.connection==='connected')ready()}
  const connection=new HostConnection({discover:async()=>({url:host.url,token:address.token}),createSocket:url=>new WebSocket(url,{headers:{origin:DEV_UI_ORIGIN}} as unknown as string[]) as unknown as SocketLike,onMessage:message=>{state=applyHostMessage(state,message);connected()},onLink:link=>{state=applyLink(state,link);connected()},createUiDrive:()=>createMountedUiDrive(page.document)})
  afterTest(t,()=>connection.stop())
  connection.start()
  const timer=setTimeout(ready,5000);try{await live;assert.ok(isLive(state)&&state.snapshotReady)}finally{clearTimeout(timer)}
  hostStore.setState(state,true)
  for(const model of [first,second,checking]){const loaded=await connection.command('proof.get',{id:model.id});assert.equal(loaded.id,model.id);runs.set(loaded.id,loaded)}
  const run=(...args:string[])=>new Promise<{status:number|null;stdout:string;stderr:string}>((resolve,reject)=>{
    const child=spawn(process.execPath,[cli,...args,'--json','--home',home],{cwd:temp,env:{HOME:temp,HOBKIN_HOME:home,PATH:''},stdio:['ignore','pipe','pipe']})
    let stdout='',stderr='';child.stdout.on('data',v=>stdout+=v);child.stderr.on('data',v=>stderr+=v);child.on('error',reject);child.on('close',status=>resolve({status,stdout,stderr}))
  })
  const success=async(...args:string[])=>{const result=await run(...args);assert.equal(result.status,0,result.stderr||result.stdout);assert.ok(!result.stdout.includes(address.token));return JSON.parse(result.stdout).view}
  const failure=async(...args:string[])=>{const result=await run(...args);assert.notEqual(result.status,0,result.stdout);assert.equal(result.stdout,'');assert.match(result.stderr,/unavailable|Usage/)}
  assert.equal((await success('open','proof',checking.id)).proofWindow.part,'run')
  assert.equal((await success('open','proof',first.id,'--part','run')).proofWindow.id,first.id)
  const graph=await success('open','proof',first.id,'--part','graph','--failure')
  assert.equal(graph.proofWindow.step,(failuresOf(first)[0] as {step:number}).step+1)
  assert.equal((await success('open','proof',first.id,'--part','graph','--step','2')).proofWindow.step,2)
  const display=await success('open','proof',first.id,'--part','graph','--view','grouped','--lens','head[i1]','--search','head[i1] = 0')
  assert.deepEqual(display.proofWindow.options,{view:'grouped',lens:'head[i1]',search:'head[i1] = 0',state:null})
  const stateAddress=qualifiedState(first.id,first.graph!.nodes[0]!.id)
  assert.equal((await success('open','proof',first.id,'--part','graph','--state',stateAddress)).proofWindow.options.state,stateAddress)
  await failure('open','proof',first.id,'--part','graph','--state',qualifiedState(second.id,first.graph!.nodes[0]!.id))
  await failure('open','proof',first.id,'--part','graph','--lens','nonexistent')
  assert.equal((await success('open','proof',first.id,'--part','graph','--view','around','--search','')).proofWindow.options.view,'around')
  await failure('open','proof',first.id,'--part','graph','--mode','words')
  nameSiblings([first.id,second.id]);paint()
  await failure('open','proof',second.id,'--adjacent','next')
  assert.deepEqual((await success('open','proof',first.id,'--adjacent','next')).proofWindow,{id:second.id,source:first.id,adjacent:'next'})
  await failure('open','proof',second.id,'--adjacent','next')
  assert.deepEqual((await success('open','proof',second.id,'--adjacent','previous')).proofWindow,{id:first.id,source:second.id,adjacent:'previous'})
  assert.equal((await success('proof','math',second.id)).proofWindow.id,second.id)
  assert.equal((await success('open','proof',second.id,'--part','math','--mode','words','--steps','all')).proofWindow.options.mode,'words')
  assert.equal((await success('proof','math',second.id,'--mode','both','--steps','fewer')).proofWindow.options.steps,'fewer')
  await failure('open','proof',second.id,'--part','math','--mode','words','--step','2')
  const mathFailure=failuresOf(second).find(f=>f.part==='math')!
  assert.equal((await success('open','proof',second.id,'--part','math','--failure')).proofWindow.step,mathFailure.index+1)
  const provedStep=second.proof!.obligations.findIndex(s=>s.status==='proved')+1
  assert.ok(provedStep>0)
  assert.equal((await success('proof','math',second.id,'--step',String(provedStep))).proofWindow.step,provedStep)
  const pendingStep=second.proof!.obligations.findIndex(s=>s.status==='pending')+1
  assert.ok(pendingStep>0)
  await failure('proof','math',second.id,'--step',String(pendingStep))
  assert.equal((await success('proof','math',second.id,'--definition',second.definitions[0]!.name)).proofWindow.definition,second.definitions[0]!.name)
  assert.ok(root)
  unbind?.()
  unbind=bindProofWindow(root as unknown as HTMLElement,{run:runs.get(second.id)!,complete:true,owner:proofOwner('/different/home',0)})
  await failure('open','proof',second.id,'--part','math','--mode','words')
  await failure('open','proof',second.id,'--part','math')
  await failure('open','proof',checking.id,'--part','graph')
  await failure('open','proof',first.id,'--part','graph','--step','999')
  await failure('open','proof',first.id,'--part','graph','--step','0')
  await failure('open','proof',absent)
  // Native Back is the same contextual path, even after multiple proof runs replaced one another.
  useView.getState().closeProof()
  assert.equal(useView.getState().screen,'home')
  assert.equal((await success('ui','state')).screen,'home')
  assert.deepEqual(proofBytes(),before,'navigation never creates or rewrites a proof record')
})

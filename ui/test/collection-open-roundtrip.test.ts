import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { Puzzle } from 'lucide-react'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { PageTabs } from '../src/features/work/PageTabs.tsx'
import { OrderChoice } from '../../integrations/github/window/OrderChoice.tsx'
import { ProjectTabs } from '../../integrations/github/window/ProjectTabs.tsx'
import type { WorkProject } from '#shared/protocol/work.ts'
import { sampleGitHub } from '../../integrations/github/protocol.ts'
import { githubListDestination, inspectGitHubList } from '../../integrations/github/window/cli-navigation.ts'
import { projectTabs } from '../../integrations/github/window/project-filter.ts'
import { defineIntegration } from '#shared/integration/manifest.ts'
import { DEV_UI_ORIGIN } from '../../host/src/access.ts'
import { afterTest, hostFor, temporaryDirectory } from '../../host/test/support.ts'
import { HostConnection, type SocketLike } from '../src/lib/host/connection.ts'
import { applyHostMessage, applyLink, initialHostState, isLive } from '../src/lib/host/state.ts'
import { mountedPage } from './mounted-page-fixture.ts'

const entry = fileURLToPath(import.meta.resolve('hobkin/src/cli/main.mjs'))
const id = 'github'
const manifest = defineIntegration({ id, name: 'Fixture', line: 'Navigation only', commands: {}, screens: [{id, label:'Fixture', line:'Navigation only', keywords:[]}] })
const component = () => null
const part = {manifest, unknown:null, sample:() => null, screens:[{id,component,icon:Puzzle}]}

test('public filtered open receives the committed tab, project and order through the live host', {timeout:30_000}, async t => {
  const directory = temporaryDirectory(t), home = join(directory, 'home')
  let modelCalls = 0, partStarts = 0, collectionReads = 0
  const readCollection = () => { collectionReads++; return {} }
  const host = await hostFor(t, {root:home,integrationFolder:[{folder:id,manifest,host:()=>{ partStarts++; return { operatorCollections: {'github.issues.v1': {read:readCollection}, 'github.pulls.v1': {read:readCollection} } } }}],keychain:false,scripted:{reply:()=>{ modelCalls++; return {text:'Unexpected'} }}})
  const page = mountedPage()
  const location = Object.getOwnPropertyDescriptor(globalThis, 'location')
  if (!location) Object.defineProperty(globalThis,'location',{configurable:true,value:{search:''}})
  afterTest(t,()=>{if(!location) Reflect.deleteProperty(globalThis,'location')})
  const prev = Object.getOwnPropertyDescriptor(globalThis,'MutationObserver')
  Object.defineProperty(globalThis,'MutationObserver',{configurable:true,value:page.Observer})
  afterTest(t,()=>{ if (prev) Object.defineProperty(globalThis,'MutationObserver',prev); else Reflect.deleteProperty(globalThis,'MutationObserver') })
  const { createMountedUiDrive } = await import('../src/app/ui-drive-window.ts')
  const { hostStore } = await import('../src/lib/host/client.ts')
  const { useView } = await import('../src/app/view-store.ts')
  const { setWindowParts, windowParts } = await import('../src/integration/registry.ts')
  const { integrationDestination, mountedIntegrationContent } = await import('../src/app/integration-window.ts')
  const { useSetup } = await import('../src/features/onboarding/store.ts')
  const beforeSetup = useSetup.getState(); afterTest(t,()=>useSetup.setState(beforeSetup,true)); useSetup.setState({open:false})
  const old = [hostStore.getState(), useView.getState(), windowParts()] as const
  afterTest(t,()=>{hostStore.setState(old[0],true);useView.setState(old[1],true);setWindowParts(old[2])})
  setWindowParts([part]); useView.setState({screen:'home',spotlight:false,veil:null,trail:[]})
  // Simulate React commit and geometry only. The selector resolution/inspection, route ownership,
  // private socket and receipt validation all run production code. No fixture node has a click method.
  const {commitBundledCollection} = await import('../src/app/collection-window.ts')
  const github = sampleGitHub(0)
  const work: WorkProject = {slug:'harbor',name:'Harbor',repo:'fixture-org/harbor',state:'chosen',priority:'P2',prMode:'off',level:'important',paused:false,open:0,prs:0,branches:0,left:0,unmerged:0,nextLookAt:null,lookError:null}
  let publications=[work], selections=0, expireDuringInspect=false
  let current: NonNullable<ReturnType<typeof githubListDestination>> = {tab:'pulls',project:null,order:'newest'}
  let render = () => {}, cleanup = () => {}
  afterTest(t,()=>cleanup())
  const mountCollection = () => {
    // One frame of Canvas's ordinary slide-in: the correct section is mounted but not yet in place.
    const section=page.content().parentElement!, frame=page.element()
    const landingRect=section.getBoundingClientRect
    section.closest=selector=>selector==='[data-canvas-surface]'?frame:null
    let arriving = true
    section.getBoundingClientRect=()=>{
      if (!arriving) return landingRect()
      queueMicrotask(()=>{arriving=false}); return {...landingRect(),left:300}
    }
    const root = page.element({bundledCollectionRoot:''})
    const element = root as unknown as HTMLElement
    root.parentElement=page.content()
    page.content().selectors.set('[data-bundled-collection-root]',root)
    render = () => {
      cleanup()
      const canonical = {...current}
      const projects = projectTabs(publications,{issues:[],sections:{requested:[],mine:[],reviewed:[]}})
      const children: typeof root[] = []
      const add = (attrs:Record<string,string>) => {
        const node=page.element(); node.parentElement=root
        for (const [key,value] of Object.entries(attrs)) node.attrs.set(key,value)
        children.push(node)
      }
      const onChoose = () => { throw Error('Navigation must not click a button') }
      const controls = [
        createElement(PageTabs,{id,label:'GitHub lists',value:canonical.tab,tabs:[{value:'pulls',label:'Pull requests'},{value:'issues',label:'Issues'}],onChoose}),
        createElement(OrderChoice,{value:canonical.order,onChoose}),
        createElement(ProjectTabs,{tabs:projects,chosen:projects.find(row=>row.slug===canonical.project)!,onChoose}),
      ].map(node=>renderToStaticMarkup(node)).join('')
      for(const [tag] of controls.matchAll(/<button\b[^>]*>/g)) {
        add(Object.fromEntries([...tag.matchAll(/ ([\w-]+)="([^"]*)"/g)].map(([,key,value])=>[key,value])))
      }
      for(const tab of ['pulls','issues']) {
        add({role:'tabpanel',id:`github-panel-${tab}`,'aria-labelledby':`github-tab-${tab}`,...(canonical.tab!==tab?{hidden:''}:{})})
      }
      root.querySelectorAll = selector => children.filter(node=>node.matches(selector))
      cleanup=commitBundledCollection(element,{component,
        inspect(target,usable) {
          const wanted=githubListDestination(target,github,true,publications,projects)
          const observed=wanted?inspectGitHubList(element,wanted,canonical,canonical.project,projects,usable):'unavailable'
          if (expireDuringInspect) {
            // Simulate a wall-clock jump during synchronous layout. No setTimeout callback runs here.
            // Restore immediately after yielding; only a guard at selection time can see the expiry.
            const realNow=Date.now
            Date.now=()=>realNow()+60_000
            queueMicrotask(()=>{Date.now=realNow})
            expireDuringInspect=false
          }
          return observed
        },
        select(target) {
          const wanted=githubListDestination(target,github,true,publications,projects)
          assert.equal(arriving,false,'wait for the newly mounted Canvas section, do not select during travel')
          assert.ok(wanted); selections++; current=wanted; queueMicrotask(render)
        },
      })
      page.changed()
    }
    render()
  }
  afterTest(t,useView.subscribe((next,previous)=>{
    if(next.screen===previous.screen) return
    queueMicrotask(()=>{
      page.mount(next.screen)
      if(next.screen !== id) return
      mountedIntegrationContent.set(page.content(),integrationDestination(id,id)!)
      mountCollection()
    })
  }))
  let state = initialHostState
  let resolveReady!: () => void, rejectReady!: (error:Error) => void
  const ready = new Promise<void>((resolve,reject)=>{resolveReady=resolve;rejectReady=reject})
  const publish = () => {
    hostStore.setState(state,true)
    if(isLive(state) && state.snapshotReady && state.snapshot.connection==='connected' && state.integrationCatalog?.some(row=>row.id===id && row.running)) resolveReady()
  }
  let hold: (() => Promise<void>) | undefined
  const connection = new HostConnection({discover:async()=>({url:host.url,token:host.token}),
    createSocket:url=>new WebSocket(url,{headers:{origin:DEV_UI_ORIGIN}} as unknown as string[]) as unknown as SocketLike,
    onMessage:message=>{state=applyHostMessage(state,message);publish()}, onLink:link=>{state=applyLink(state,link);publish()},
    createUiDrive:()=>{
      const mounted = createMountedUiDrive(page.document)
      return { ...mounted, async run(action, signal, wireReady) {
        const result = await mounted.run(action, signal, wireReady)
        if (action.kind === 'open-collection' && result.ok && hold) await hold()
        return result
      } }
    },
  })
  afterTest(t,()=>connection.stop());connection.start()
  const timer=setTimeout(()=>rejectReady(Error('Disposable integration was not ready')),5000)
  try {await ready} finally {clearTimeout(timer)}
  const run = (...args:string[]) => new Promise<{code:number;out:string;err:string}>(resolve=>{
    execFile(process.execPath,[entry,...args,'--json','--home',home],{cwd:directory,timeout:12_000,env:{HOME:directory,XDG_CONFIG_HOME:directory,HOBKIN_HOME:home,HOBKIN_TURN:'',PATH:process.env.PATH??''}},(error,out,err)=>resolve({code:error?1:0,out,err}))
  })
  const result=await run('open','integration',id,'--tab','issues','--project','harbor','--order','oldest')
  assert.equal(result.code,0,result.err)
  assert.deepEqual(JSON.parse(result.out).view.collection,{integration:id,screen:id,collection:'github.issues.v1',project:'harbor',order:'oldest'})
  assert.deepEqual(current,{tab:'issues',project:'harbor',order:'oldest'})
  assert.equal(JSON.parse(result.out).home,home); assert.ok(!result.out.includes(host.token))
  assert.equal(page.mounted(),id); assert.equal(selections,1)
  const ordinary=await run('open','integration',id)
  assert.equal(ordinary.code,0,ordinary.err); assert.deepEqual(JSON.parse(ordinary.out).view.integrationRoute,{id,screen:id})
  assert.ok(!Object.hasOwn(JSON.parse(ordinary.out).view,'collection'))
  assert.deepEqual(current,{tab:'issues',project:'harbor',order:'oldest'},'unnamed open preserves the current list')
  const reset=await run('open','integration',id,'--tab','pulls')
  assert.equal(reset.code,0,reset.err); assert.deepEqual(current,{tab:'pulls',project:null,order:'newest'})
  expireDuringInspect=true
  const expired=await run('open','integration',id,'--tab','issues')
  assert.equal(selections,2,'a clock-expired request must not select even before the abort timer fires')
  assert.notEqual(expired.code,0);assert.match(expired.err,/timeout/);assert.equal(expired.out,'')
  for(const args of [['--project','absent'],['--project','harbor']]) {
    if(args[1]==='harbor') { publications=[work,work]; render() }
    const refused=await run('open','integration',id,'--tab','issues',...args)
    assert.notEqual(refused.code,0); assert.equal(refused.out,'')
  }
  for(const toggle of [page.dialog,page.hide]) {
    toggle(true)
    assert.notEqual((await run('open','integration',id,'--tab','issues')).code,0)
    toggle(false)
  }
  const read=await run('ui','state'); assert.equal(read.code,0,read.err); assert.ok(!Object.hasOwn(JSON.parse(read.out).view,'collection'))
  assert.equal(selections,2,'no selections on refused requests')
  publications=[work]; render()
  let readyReceipt!: () => void, releaseReceipt!: () => void
  const receiptReady = new Promise<void>(resolve => { readyReceipt = resolve })
  const release = new Promise<void>(resolve => { releaseReceipt = resolve })
  hold = () => { readyReceipt(); return release }
  const pending = run('open','integration',id,'--tab','issues','--project','harbor','--order','oldest')
  await receiptReady // The old part's exact rendered receipt is now pending delivery.
  try {
    await connection.command('integrations.setRunning',{id,running:false})
    await connection.command('integrations.setRunning',{id,running:true})
    assert.equal(partStarts,2,'a different admitted bundled host part is now active')
  } finally { releaseReceipt(); hold = undefined }
  const replaced = await pending
  assert.notEqual(replaced.code,0,'replaced host part must not attest the prior part’s selection')
  assert.equal(replaced.out,''); assert.match(replaced.err,/stale/)
  assert.equal(collectionReads,0); assert.equal(modelCalls,0)
})

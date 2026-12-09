import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Puzzle } from 'lucide-react'
import { defineIntegration } from '#shared/integration/manifest.ts'
import { isUiDriveView } from '#shared/protocol/ui-drive.ts'
import { commitSpotlightBatch } from '../src/integration/observed-capabilities.ts'
import { commitMenuIndicator } from '../src/integration/committed-menu-indicator.ts'
import { spotlightFields, spotlightRows } from '../src/app/shell-spotlight.ts'
import { screenTargets } from '../src/app/spotlight-entries.ts'
import { hostStore } from '../src/lib/host/client.ts'
import { useSettings } from '../src/features/settings/store.ts'
import { mountedIntegrationContent, integrationDestination } from '../src/app/integration-window.ts'
import { mountedShell } from '../src/app/shell-window.ts'
import { createUiDrive, type UiDriveObservation } from '../src/app/ui-drive.ts'
import { useView } from '../src/app/view-store.ts'
import { setWindowParts, windowParts } from '../src/integration/registry.ts'

const id = 'disposable', screen = 'fixture-screen'
const entry = {id, running:true, name:'Fixture', line:'Fixture'}
const part = {manifest: defineIntegration({id, name:'Fixture', line:'Fixture', commands:{}, screens:[{id:screen,label:'Fixture',line:'Fixture',keywords:[]}]}), unknown:null, sample:() => null, screens:[{id:screen,component:() => null,icon:Puzzle}]}
const cap = {kind:'shell',op:'integration-capabilities',id,epoch:'fixture-epoch'} as const
const open = {kind:'shell',op:'open-target',target:'integration',id,screen} as const
const hide = {kind:'shell',op:'integration-menu',id,screen,visible:false} as const

function fixture() {
  const oldHost = hostStore.getState(), oldView = useView.getState(), oldParts = windowParts(), oldSettings = useSettings.getState()
  setWindowParts([part])
  hostStore.setState({link:'open', owner:{state:'live',limits:{images:0,imageBytes:0}}, snapshotReady:true,snapshot:{...oldHost.snapshot,connection:'connected'},integrationCatalog:[entry]})
  useView.setState({screen:'home'})
  useSettings.setState({screensOutOfMenu:[]})
  let owner: object = {}, mounted = 'home', tabs: object[] = [], visible = true, overlayStack: UiDriveObservation['overlayStack'] = []
  const tab = {dataset:{uiDriveIntegrationTab:screen,uiDriveIntegration:id},isConnected:true,closest:() => nav,matches:() => false}
  tabs = [tab]
  const nav = {querySelectorAll: () => tabs, isConnected:true, contains:(node:object) => tabs.includes(node)}
  let uncommit = commitMenuIndicator(id,screen,tab as unknown as HTMLElement,nav as unknown as HTMLElement,null,hostStore.getState())
  const main = {dataset:{get activeCanvasScreen() {return mounted}},querySelector: (selector:string) => selector.includes('aria-label="Screens"') ? nav : null}
  let spotNodes: object[] = []
  const field = {matches:() => false}, panel = {querySelector:(selector:string) => selector === 'input[role="combobox"]' ? field : null, querySelectorAll:() => spotNodes}
  spotlightFields.set(field,{text:'private',chosen:'private-key',rows:[],filter:() => {throw Error('unexpected filter')},point:() => {throw Error('unexpected point')},close:() => {throw Error('unexpected close')}})
  const page = {querySelector:(selector:string) => selector === '[data-active-canvas-screen]' ? main : selector === '[data-spotlight][role="dialog"]' && overlayStack?.includes('spotlight') ? panel : null} as unknown as Document
  const drawn = (node: Element|null|undefined): node is HTMLElement => !!node
  const shell = mountedShell(page, drawn, () => true)
  const observe = (): UiDriveObservation => shell.inspect({screen:mounted === 'home' ? 'home' : 'integration-screen', routeKey:mounted,owner,visible,overlay:overlayStack?.includes('spotlight') ? 'spotlight' : null,overlayStack,focus:'screen',selection:null,controls:[]})
  let clock = 0, onWait = () => {}
  const drive = createUiDrive({observe,shell:shell.shell,integrationCapabilities:shell.integrationCapabilities, currentRoute: () => useView.getState().screen, currentScreen: () => useView.getState().screen === 'home' ? 'home' : 'integration-screen', navigate:() => {throw Error('unexpected navigation')},subscribeView:useView.subscribe,wait:async() => {clock += 1000; onWait()},now:() => clock})
  const showSpotlight = () => {
    overlayStack=['spotlight'];useView.getState().openSpotlight()
    const rows=spotlightRows(screenTargets([]).filter(row=>row.id===`screen:${screen}`))
    spotNodes=rows.map(row=>({dataset:{spotlightKey:row.key},matches:()=>false}))
    spotlightFields.set(field,{text:'fixture',rows,filter:()=>{},point:()=>{},close:()=>{overlayStack=[];useView.getState().closeSpotlight();spotNodes=[]}})
  }
  return {drive,tab,showSpotlight,owner:() => owner, setTabs:(next:object[]) => {tabs=next}, mountTab:() => { uncommit(); const fresh={...tab}; tabs=[fresh]; uncommit=commitMenuIndicator(id,screen,fresh as unknown as HTMLElement,nav as unknown as HTMLElement,null,hostStore.getState()) }, setVisible:(value:boolean) => {visible=value}, stack:(value:UiDriveObservation['overlayStack']) => {overlayStack=value}, swap:() => {owner={}}, onWait:(callback:()=>void) => {onWait=callback}, mount:(landed:boolean) => {mounted=screen; owner={}; if (landed) mountedIntegrationContent.set(owner,integrationDestination(id,screen)!)}, close:() => {drive.dispose();uncommit();hostStore.setState(oldHost,true);useView.setState(oldView,true);setWindowParts(oldParts);useSettings.setState(oldSettings,true)}}
}

test('integration capabilities are exact current mounted evidence, never a navigation or pin mutation', async () => {
  const f = fixture()
  try {
    const before = useSettings.getState(), view = useView.getState(), host = hostStore.getState(), owner = f.owner()
    const capResult = await f.drive.run(cap)
    assert.equal(capResult.ok, true)
    if (!capResult.ok) return
    assert.deepEqual(capResult.view.integrationCapabilities,{integration:id,screens:[{id:screen,pinned:true,rendered:true,kind:'bundled',indicator:null}],home:null,spotlight:null})
    assert.equal(isUiDriveView(capResult.view),true)
    assert.equal(useView.getState(),view);assert.equal(useSettings.getState(),before);assert.equal(hostStore.getState(),host);assert.equal(f.owner(),owner)
    for (const kind of ['state','read'] as const) {const result=await f.drive.run({kind});assert.equal(result.ok && 'integrationCapabilities' in result.view,false)}
    hostStore.setState({slices:{...host.slices,[id]:{newer:true}}})
    const staleIndicator = await f.drive.run(cap)
    assert.ok(staleIndicator.ok)
    if (staleIndicator.ok) assert.deepEqual(staleIndicator.view.integrationCapabilities?.screens,[{id:screen,pinned:true,rendered:true,kind:'bundled'}],'newer slice does not certify an observed indicator')
    f.setTabs([{dataset:{uiDriveIntegrationTab:screen,uiDriveIntegration:'other'}}])
    assert.equal((await f.drive.run(cap)).ok,false,'wrong owner marker is not a current landmark')
    assert.equal((await f.drive.run(hide)).ok,false,'wrong owner cannot attest a hidden pin')
    f.setTabs([{...f.tab}])
    assert.equal((await f.drive.run(cap)).ok,false,'a copied same-owner marker has no commit provenance')
    assert.equal((await f.drive.run(hide)).ok,false,'a stale landmark cannot authorize menu mutation')
    assert.equal(useSettings.getState(),before)
    f.setTabs([f.tab]);f.stack(['dialog'])
    assert.equal((await f.drive.run(cap)).ok,false)
    f.stack([]);f.setVisible(false)
    assert.equal((await f.drive.run(cap)).ok,false)
  } finally { f.close() }
})

test('integration receipts require exact committed landing; ordinary reads retain opaque selection', async () => {
  const f = fixture()
  try {
    f.onWait(() => f.mount(false))
    assert.equal((await f.drive.run(open)).ok,false,'route store and unregistered owner do not prove arrival')
    f.mount(true)
    const result = await f.drive.run(open)
    assert.equal(result.ok,true)
    if (!result.ok) return
    assert.equal(result.view.selection,`integration-screen:${screen}`)
    assert.deepEqual(result.view.integrationRoute,{id,screen})
    assert.equal(isUiDriveView(result.view),true)
    for (const kind of ['state','read'] as const) {const next = await f.drive.run({kind});assert.ok(next.ok);if (next.ok) {assert.notEqual(next.view.selection,result.view.selection);assert.equal(next.view.integrationRoute,undefined)}}
    f.onWait(() => {f.swap();f.setTabs([])})
    assert.equal((await f.drive.run(hide)).ok,false,'replacement owner may not acknowledge pin after navigation')
  } finally { f.close() }
  const g = fixture()
  try {
    g.onWait(() => g.setTabs([]))
    const result = await g.drive.run(hide)
    assert.equal(result.ok,true)
    if (result.ok) {assert.deepEqual(result.view.integrationMenu,{id,screen,visible:false});assert.equal(result.view.effect,'integration-menu');assert.equal(isUiDriveView(result.view),true)}
    g.onWait(g.mountTab)
    const shown = await g.drive.run({...hide,visible:true})
    assert.ok(shown.ok)
    if (shown.ok) {assert.deepEqual(shown.view.integrationMenu,{id,screen,visible:true});assert.equal(shown.view.effect,'integration-menu')}
    const state = await g.drive.run({kind:'state'})
    assert.equal(state.ok && 'integrationMenu' in state.view,false)
  } finally {g.close()}
  const replacement = fixture()
  try {
    replacement.onWait(() => {
      replacement.setTabs([])
      hostStore.setState({integrationCatalog:[{...entry}]})
    })
    assert.equal((await replacement.drive.run(hide)).ok,false,'a new catalog generation cannot acknowledge an earlier menu action')
  } finally {replacement.close()}
})

test('sole committed Spotlight yields only opaque scoped contributions, never the underlying screen', async () => {
  const f = fixture()
  const source = hostStore.getState()
  const undo = commitSpotlightBatch([{part,receipts:[{kind:'action',ref:0}]}],source)
  try {
    f.stack(['spotlight'])
    const result = await f.drive.run(cap)
    assert.ok(result.ok)
    if (result.ok) {
      assert.equal(isUiDriveView(result.view),true)
      assert.deepEqual(result.view,{screen:'spotlight',revision:result.view.revision,visible:true,focus:null,overlay:'spotlight',selection:null,overlayStack:['spotlight'],surface:'spotlight',integrationCapabilities:{integration:id,scope:'spotlight',screens:[],home:null,spotlight:[{kind:'action',ref:0}]}})
    }
    assert.equal((await f.drive.run(open)).ok,false)
    f.stack(['spotlight','dialog'])
    assert.equal((await f.drive.run(cap)).ok,false)
    f.stack(['spotlight'])
    hostStore.setState({integrationCatalog:[{...entry}]})
    assert.equal((await f.drive.run(cap)).ok,false,'stale contribution source cannot attest the new catalog')
  } finally {undo();f.close()}
})


test('Spotlight manifest navigation binds the exact mounted route and rejects paused or replaced contributions',async()=>{
  const f=fixture()
  try{
    f.showSpotlight()
    const first=await f.drive.run({kind:'read'})
    assert.ok(first.ok)
    const ref=first.view.controls!.find(row=>row.integrationTarget?.id===id)!.ref
    hostStore.setState({integrationCatalog:[{...entry,running:false}]})
    assert.equal((await f.drive.run({kind:'shell',op:'choose',ref,value:'open'})).ok,false)
    assert.equal(useView.getState().screen,'home')
    hostStore.setState({integrationCatalog:[{...entry}]})
    assert.equal((await f.drive.run({kind:'shell',op:'choose',ref,value:'open'})).ok,false,'old row cannot redirect to resumed instance')
    f.showSpotlight()
    const current=await f.drive.run({kind:'read'})
    assert.ok(current.ok)
    const next=current.view.controls!.find(row=>row.integrationTarget?.id===id)!
    assert.notEqual(next.ref,ref)
    f.onWait(()=>f.mount(true))
    const result=await f.drive.run({kind:'shell',op:'choose',ref:next.ref,value:'open'})
    assert.ok(result.ok)
    assert.deepEqual(result.view.integrationRoute,{id,screen})
    assert.equal(result.view.screen,'integration-screen')
    assert.equal(result.view.selection,`integration-screen:${screen}`)
  }finally{f.close()}
})


test('screen menu lists and chooses a current contributed tab, never a hidden or copied tab', async()=>{
  const f=fixture()
  try{
    const current=await f.drive.run({kind:'shell',op:'menu-open',id:'screens'})
    assert.ok(current.ok);assert.equal(current.view.surface,'menu');assert.deepEqual(current.view.controls?.map(row=>row.label),['Fixture'])
    const ref=current.view.controls![0]!.ref
    useSettings.setState({screensOutOfMenu:[screen]})
    assert.equal((await f.drive.run({kind:'shell',op:'menu-choose',ref})).ok,false)
    useSettings.setState({screensOutOfMenu:[]})
    f.setTabs([{...f.tab}])
    const copied=await f.drive.run({kind:'read'});assert.ok(copied.ok);assert.deepEqual(copied.view.controls,[])
    f.setTabs([f.tab,{...f.tab}])
    const duplicate=await f.drive.run({kind:'read'});assert.ok(duplicate.ok);assert.deepEqual(duplicate.view.controls,[])
    f.setTabs([f.tab]);const exact=await f.drive.run({kind:'read'});assert.ok(exact.ok);assert.equal(exact.view.controls?.length,1)
    f.onWait(()=>f.mount(true))
    const landed=await f.drive.run({kind:'shell',op:'menu-choose',ref:exact.view.controls![0]!.ref})
    assert.ok(landed.ok);assert.equal(landed.view.screen,'integration-screen');assert.equal(landed.view.overlay,null)
  }finally{f.close()}
})

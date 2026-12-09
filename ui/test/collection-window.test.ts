import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Puzzle } from 'lucide-react'
import { defineIntegration } from '#shared/integration/manifest.ts'
import { commitBundledCollection, openMountedCollection } from '../src/app/collection-window.ts'
import { integrationDestination, mountedIntegrationContent } from '../src/app/integration-window.ts'
import { createUiDrive, type UiDriveObservation } from '../src/app/ui-drive.ts'
import { useView } from '../src/app/view-store.ts'
import { setWindowParts, windowParts } from '../src/integration/registry.ts'
import { hostStore } from '../src/lib/host/client.ts'

const id = 'github'
const component = () => null
const manifest = defineIntegration({id, name:'Fixture', line:'Fixture', commands:{}, screens:[{id,label:'Fixture',line:'',keywords:[]}]})
const part = {manifest,unknown:null,sample:()=>null,screens:[{id,component,icon:Puzzle}]}
const action = {kind:'open-collection',integration:id,screen:id,collection:'github.issues.v1',order:'oldest',project:'harbor'} as const

test('a selected route and copied markers cannot replace a registered component commit; do not replay a superseded selection', async t => {
  const original = [hostStore.getState(),useView.getState(),windowParts()] as const
  t.after(()=>{hostStore.setState(original[0],true);useView.setState(original[1],true);setWindowParts(original[2])})
  const entry = {id,running:true,name:'Fixture',line:'Fixture'}
  for (const scenario of ['success','no-binding','no-commit','wrong-component','owner','root','part','catalog','inactive','superseded','hidden','covered','manual','deadline','abort','never-committed'] as const) {
    hostStore.setState({link:'open',owner:{state:'live',limits:{images:0,imageBytes:0}},snapshotReady:true,snapshot:{...original[0].snapshot,connection:'connected'},integrationCatalog:[entry]})
    setWindowParts([part]); useView.setState({screen:id,trail:[]})
    let root = {contains:()=>true} as unknown as HTMLElement
    let owner = {querySelectorAll:()=>[root]}
    const target = integrationDestination(id,id)!
    if (scenario!=='no-commit') mountedIntegrationContent.set(owner,target)
    let selected = false, selections = 0, clock = 0, takeover = 0, waits = 0
    let visible = true, overlay: string|null = null
    const controller = new AbortController()
    let cleanup = () => {}
    const commit = () => {
      cleanup()
      cleanup = commitBundledCollection(root, {component:scenario==='wrong-component' ? ()=>null : component,
        inspect: () => selected ? 'selected' : 'different', select: () => { selections++ },
      })
    }
    if(scenario!=='no-binding') commit()
    const observe = (): UiDriveObservation => ({screen:'integration-screen',routeKey:id,visible,overlay,selection:null,focus:null,owner,controls:[]})
    const drive = createUiDrive({observe,currentScreen:()=>'integration-screen',currentRoute:()=>useView.getState().screen,subscribeView:useView.subscribe,
      openCollection:(request,before,mayAct)=>openMountedCollection(request,before,node=>!!node,mayAct),takeover:()=>takeover,now:()=>clock,
      navigate:()=>{throw Error('Already on owned screen')},wait:async()=>{
        clock+=500; waits++
        if (scenario==='never-committed') return
        selected=scenario!=='superseded'
        if(scenario==='owner') {owner={querySelectorAll:()=>[root]}; mountedIntegrationContent.set(owner,target)}
        if(scenario==='root') root={contains:()=>true} as unknown as HTMLElement
        if(scenario==='part') setWindowParts([{...part}])
        if(scenario==='catalog') hostStore.setState({integrationCatalog:[{...entry}]})
        if(scenario==='inactive') hostStore.setState({integrationCatalog:[{...entry,running:false}]})
        if(scenario==='hidden') visible=false
        if(scenario==='covered') overlay='dialog'
        if(scenario==='manual') takeover++
        if(scenario==='deadline') clock+=5000
        if(scenario==='abort') controller.abort()
        commit()
      },
    })
    try {
      const result=await drive.run(action,controller.signal)
      assert.equal(result.ok,scenario==='success',scenario)
      assert.ok(selections<=1,`${scenario}: no retry`)
      if(['no-binding','no-commit','wrong-component'].includes(scenario)) assert.equal(selections,0,scenario)
      if(scenario==='success') assert.equal(waits,1,'selection needs its next component commit')
    } finally {drive.dispose();cleanup()}
  }
})

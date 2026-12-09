import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createUiDrive, type UiDriveObservation } from '../src/app/ui-drive.ts'
import { mountedShell } from '../src/app/shell-window.ts'
import { hostStore } from '../src/lib/host/client.ts'
import { useView } from '../src/app/view-store.ts'
import { mountedPage } from './mounted-page-fixture.ts'

/** Native scroll container is the marked review code region, not arbitrary text, a selector, or a coordinate. */
test('review code scroll is a scoped, observed gesture; old view, protected overlay and disconnected seat refuse', async t=>{
  const oldHost=hostStore.getState(), oldView=useView.getState()
  t.after(()=>{hostStore.setState(oldHost,true);useView.setState(oldView,true)})
  hostStore.setState({link:'open',owner:{state:'live',limits:{images:0,imageBytes:0}},snapshotReady:true,snapshot:{...oldHost.snapshot,connection:'connected'}})
  useView.setState({screen:'review',veil:null,spotlight:false,trail:[]})
  const page=mountedPage(), root=page.element(), seat={}
  const code=Object.assign(page.element({rvCode:''}),{clientHeight:100,scrollHeight:300,scrollTop:0})
  code.parentElement=root
  root.selectors.set('[data-rv-code]',code)
  const drawn=(node:Element|null|undefined):node is HTMLElement=>!!node&&node.isConnected
  const shell=mountedShell(page.document,drawn,()=>true)
  let observation:UiDriveObservation={screen:'review',routeKey:'review',owner:root,visible:true,focus:null,overlay:null,overlayStack:[],selection:'review:one',reviewSeat:seat,reviewIdentity:'fixture-one',controls:[]}
  const drive=createUiDrive({observe:()=>shell.inspect(observation),currentScreen:()=> 'review',currentRoute:()=> 'review',navigate:()=>{},subscribeView:()=>()=>{},shell:shell.shell,wait:async()=>{throw Error('gesture must be immediately visible')}})
  t.after(drive.dispose)
  const read=async()=>{const result=await drive.run({kind:'read'});assert.ok(result.ok);return result.view.controls??[]}
  const first=(await read()).find(control=>control.label==='Review code')!
  assert.deepEqual(first.gestures,['scroll','press'])
  assert.equal((await drive.run({kind:'shell',op:'scroll',ref:first.ref,direction:'up'})).ok,false)
  const down=await drive.run({kind:'shell',op:'scroll',ref:first.ref,direction:'down'})
  assert.ok(down.ok);assert.equal(down.view.effect,'scroll');assert.equal(code.scrollTop,100)
  assert.deepEqual(await drive.run({kind:'shell',op:'scroll',ref:first.ref,direction:'down'}),{ok:false,error:{code:'stale',message:'The window or its view has changed.'}})
  const current=(await read()).find(control=>control.label==='Review code')!
  const previous=await drive.run({kind:'shell',op:'press',ref:current.ref,key:'PageUp'})
  assert.ok(previous.ok);assert.equal(previous.view.effect,'press');assert.equal(code.scrollTop,0)
  const covered=(await read()).find(control=>control.label==='Review code')!
  observation={...observation,overlay:'dialog',overlayStack:['dialog']}
  assert.deepEqual(await read(),[])
  assert.equal((await drive.run({kind:'shell',op:'scroll',ref:covered.ref,direction:'down'})).ok,false)
  observation={...observation,overlay:null,overlayStack:[]}
  const disconnected=(await read()).find(control=>control.label==='Review code')!
  hostStore.setState({link:'lost'})
  assert.equal((await drive.run({kind:'shell',op:'scroll',ref:disconnected.ref,direction:'down'})).ok,false)
  assert.equal(code.scrollTop,0)
})

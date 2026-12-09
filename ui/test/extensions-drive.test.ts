import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ExtensionsState } from '#shared/pi-resources/wire.ts'
import { dispatchExtensionsDrive, mountExtensions, type ExtensionSelection } from '../src/app/extensions-window-drive.ts'
import { useExtensions, type ExtensionActions } from '../src/features/extensions/store.ts'
import { hostStore } from '../src/lib/host/index.ts'
import { useView } from '../src/app/view-store.ts'

const entry={path:'/fixture/a/extensions/shared.ts',name:'shared.ts',file:'/fixture/a/extensions/shared.ts',on:true,from:'folder' as const}
const catalog:ExtensionsState={settings:'/fixture/a/settings.json',readAt:'2026-01-01T00:00:00.000Z',error:null,problems:[],packages:[],own:[entry],builtIn:[],updates:{checking:false,checkedAt:null}}

test('native mount reads cache, selects exact detail, hands off confirmation, and rejects other owners',async t=>{
  const oldHost=hostStore.getState(),oldView=useView.getState(),oldResources=useExtensions.getState()
  hostStore.setState({home:'/fixture/home-a',epoch:81,link:'open',owner:{state:'live',limits:{images:0,imageBytes:0}},snapshotReady:true,snapshot:{...oldHost.snapshot,connection:'connected'}})
  useView.setState({screen:'extensions'})
  useExtensions.setState({live:catalog})
  let selected:ExtensionSelection|null=null, intent:string|null=null, fresh=0, checks=0, writes=0, scrolls=0
  const root={isConnected:true,querySelector:(q:string)=>q==='[data-extension-confirm]'&&intent?{}:null,querySelectorAll:(q:string)=>{
    if(q==='[data-extension-selection]'&&selected)return [{dataset:{extensionSelection:'path' in selected?selected.path:selected.source},scrollIntoView:()=>scrolls++}]
    if(q==='[data-extension-confirm]'&&intent&&selected&&'path' in selected)return [{dataset:{extensionConfirm:selected.path,extensionIntent:intent}}]
    return []
  }} as unknown as HTMLElement
  const close=mountExtensions({root,select:target=>{selected=target;intent=null},prepare:(choice,on)=>{selected={path:choice.entry.path};intent=on?'enable':'disable'}})
  t.after(()=>{close();hostStore.setState(oldHost,true);useView.setState(oldView,true);useExtensions.setState(oldResources,true)})
  const actions:ExtensionActions={refresh:async()=>{fresh++},checkUpdates:async()=>{checks++;useExtensions.setState({live:{...catalog,updates:{checking:false,checkedAt:'2026-01-02T00:00:00.000Z'}}})},turn:async()=>{writes++}}
  const drive=(op:Parameters<typeof dispatchExtensionsDrive>[0])=>dispatchExtensionsDrive(op,()=>true,screen=>screen==='extensions',actions)
  const list=await drive({kind:'extensions-drive',op:'list'})
  assert.equal(list?.status,'cached');assert.equal(fresh,0);assert.equal(checks,0)
  assert.equal((await drive({kind:'extensions-drive',op:'refresh'}))?.status,'fresh');assert.equal(fresh,1)
  assert.equal(await drive({kind:'extensions-drive',op:'show',path:'/fixture/foreign/extensions/shared.ts'}),undefined)
  const exact=await drive({kind:'extensions-drive',op:'show',path:entry.path})
  assert.deepEqual(exact?.selection,{path:entry.path});assert.equal(fresh,3);assert.equal(scrolls,1)
  const prepared=await drive({kind:'extensions-drive',op:'disable',path:entry.path})
  assert.equal(prepared?.status,'awaiting-user');assert.equal(prepared.persisted,false);assert.equal(writes,0)
  assert.equal(await drive({kind:'extensions-drive',op:'enable',path:entry.path}),undefined,'an unrelated request cannot replace a pending confirmation')
  const checked=await drive({kind:'extensions-drive',op:'check-updates'})
  assert.equal(checked?.status,'checked');assert.equal(checks,1);assert.equal(writes,0)
  hostStore.setState({home:'/fixture/home-b',epoch:82})
  assert.equal(useExtensions.getState().live,null,'cache is never carried to a different host owner')
  assert.equal(await dispatchExtensionsDrive({kind:'extensions-drive',op:'disable',path:entry.path},()=>false,()=>true,actions),undefined)
})

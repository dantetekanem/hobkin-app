import assert from 'node:assert/strict'
import { test } from 'node:test'
import { hostStore } from '../src/lib/host/client.ts'
import { useView } from '../src/app/view-store.ts'
import { openMountedWork } from '../src/app/work-window.ts'
import type { UiDriveObservation } from '../src/app/ui-drive.ts'
import { sampleWork } from '../src/features/work/sample.ts'
import { queueSignature } from '../src/features/work/queue-sheet.ts'

/** The mounted controls in this disposable window change only their own ARIA state and the dialog owner.
 * Their action counter would also catch an accidental click on a queue row or allowance confirmation. */
function fixture() {
  const oldHost = hostStore.getState(), oldView = useView.getState()
  const sample = sampleWork()
  const row = sample.queue.find(row => row.slug && sample.projects.some(project => project.slug === row.slug))!
  const work = {...sample, enabled:false, agents:0, queue:[row], queued:1, allowance:{at:'2026-01-01T00:00:00Z',limit:100,proposed:200,used:100}}
  hostStore.setState({link:'open',owner:{state:'live',limits:{images:0,imageBytes:0}},snapshotReady:true,snapshot:{...oldHost.snapshot,connection:'connected'},work})
  useView.setState({screen:'home', trail:[]})
  let active: unknown = null, overlay: NonNullable<UiDriveObservation['overlayStack']> = [], danger = 0
  type Mark = ReturnType<typeof mark>
  function mark(attributes: Record<string,string> = {}, click = () => {}) {
    const node = {attributes,isConnected:true, getAttribute:(attribute:string) => attributes[attribute] ?? null,
      closest:()=>null,matches:()=>false,scrollIntoView:()=>{},focus:()=>{active=node},click}
    return node
  }
  const radioAll = mark({'data-slug':'','aria-checked':'true'},()=>{radioAll.attributes['aria-checked']='true';radioOne.attributes['aria-checked']='false'})
  const radioOne = mark({'data-slug':row.slug!,'aria-checked':'false'},()=>{radioAll.attributes['aria-checked']='false';radioOne.attributes['aria-checked']='true'})
  const selected = () => radioAll.attributes['aria-checked']==='true' ? radioAll : radioOne
  const tabs = ['work','reviews','numbers'].map((name,index)=>mark({'data-ui-drive-tab':name,'aria-selected':String(index===0)},()=>tabs.forEach(tab=>tab.attributes['aria-selected']=String(tab.attributes['data-ui-drive-tab']===name))))
  const allowance = mark({'data-work-allowance':work.allowance.at},()=>danger++)
  const workloadButton = mark({},()=>{overlay=['detail-workload']})
  const settingControl = mark({},()=>danger++)
  const setting = {...mark({'data-setting':'dailyTokens'}),contains:(node:unknown)=>node===settingControl,querySelector:()=>settingControl}
  const workload = {...mark({'data-ui-drive-overlay':'detail-workload'}),querySelectorAll:(selector:string)=>selector==='[data-setting]'?[setting]:[]}
  const queueButton = mark({},()=>{filter.attributes['data-work-queue-project']=selected().attributes['data-slug']!;overlay=['detail-queue']})
  const queueRow = mark({'data-sheet-row':row.key,'data-work-queue-slug':row.slug!},()=>danger++)
  let queueRows: Mark[] = [queueRow]
  const filter = mark({'data-work-queue-project':'','data-work-queue-signature':queueSignature(work.queue, work.queued)})
  const popup = { ...mark({'data-ui-drive-overlay':'detail-queue'}),querySelectorAll:(selector:string) => selector==='[data-work-queue-project]'?[filter]:selector==='[data-sheet-row]'?queueRows:[] }
  const root = {...mark(),querySelectorAll:(selector:string) => selector==='[role="tab"][data-ui-drive-tab]'?tabs:selector==='[role="radio"][data-slug][aria-checked="true"]'?[selected()]:selector==='[role="radio"][data-slug]'?[radioAll,radioOne]:selector==='[data-work-queue]'?[queueButton]:selector==='[data-work-workload]'?[workloadButton]:selector==='[data-work-allowance]'?[allowance]:[]}
  const content = {...mark(),querySelectorAll:(selector:string)=>selector==='[data-work-drive-root]'?[root]:[]}
  const page = {get activeElement(){return active},querySelectorAll:(selector:string) => selector==='[data-ui-drive-overlay]'?overlay.includes('detail-queue')?[popup]:overlay.includes('detail-workload')?[workload]:[]:selector.includes('[data-active-canvas-screen="work"]')?[content]:[] } as unknown as Document
  const observe = ():UiDriveObservation => ({screen:useView.getState().screen,routeKey:useView.getState().screen,owner:overlay.length?null:content,visible:true,focus:active?'screen':null,overlay:overlay.length?'dialog':null,overlayStack:overlay,selection:null,controls:[]})
  const drawn = (node:Element|null|undefined):node is HTMLElement => !!node
  return {row,work,tabs,selected,observe,allowance,settingControl,chooseOther:()=>radioOne.click(),open:(action:Parameters<typeof openMountedWork>[0])=>openMountedWork(action,observe(),page,drawn,()=>true),active:()=>active,queueRow,danger:()=>danger,duplicate:()=>{queueRows=[queueRow,{...queueRow}]},cover:()=>{overlay=['question']},close:()=>{hostStore.setState(oldHost,true);useView.setState(oldView,true)}}
}

test('Work landing commits the requested tab and project without changing mode or worker count', () => {
  const f=fixture()
  try {
    const start = hostStore.getState().work
    const land=f.open({tab:'statistics'})!
    assert.equal(land(f.observe()),false,'tab click is not yet a receipt')
    assert.equal(land(f.observe()),true)
    assert.deepEqual(land.receipt,{tab:'statistics'})
    assert.equal(useView.getState().screen,'work')
    assert.equal(useView.getState().trail.at(-1)?.screen,'home')
    const choose=f.open({tab:'work',project:f.row.slug})!
    assert.equal(choose(f.observe()),false)
    assert.equal(choose(f.observe()),false)
    assert.equal(choose(f.observe()),true)
    assert.deepEqual(choose.receipt,{tab:'work',project:f.row.slug})
    const clear=f.open({project:null})!
    assert.equal(clear(f.observe()),false)
    assert.equal(clear(f.observe()),true)
    assert.deepEqual(clear.receipt,{tab:'work',project:null})
    assert.equal(hostStore.getState().work,start)
    assert.equal(hostStore.getState().work?.enabled,false);assert.equal(hostStore.getState().work?.agents,0)
    assert.equal(f.danger(),0)
  } finally {f.close()}
})

test('Work queue row focus lands only on the exact sole sheet and never presses Run next', () => {
  const f=fixture()
  try {
    const land=f.open({project:f.row.slug, section:'queue',item:f.row.key})!
    assert.equal(land(f.observe()),false)
    assert.equal(land(f.observe()),false)
    assert.equal(land.expectedOverlay,'detail-queue')
    f.duplicate()
    assert.equal(land(f.observe()),false,'ambiguous row')
    assert.equal(land.receipt,undefined)
    assert.equal(f.danger(),0)
  } finally {f.close()}
  const g=fixture()
  try {
    const land=g.open({section:'queue',item:g.row.key})!
    assert.equal(land(g.observe()),false)
    assert.equal(land(g.observe()),false,'focus must be observed separately')
    assert.equal(g.active(),g.queueRow)
    assert.equal(land(g.observe()),true)
    assert.deepEqual(land.receipt,{tab:'work',project:null,section:'queue',item:g.row.key})
    assert.equal(g.danger(),0)
    assert.equal(hostStore.getState().work?.enabled,false);assert.equal(hostStore.getState().work?.agents,0)
    g.cover()
    assert.equal(g.open({section:'queue'}),undefined,'existing covered window must refuse')
  } finally {g.close()}
})

test('stale project and stale request fail closed before leaving Home', () => {
  const f=fixture()
  try {
    assert.equal(f.open({project:'no-such-project'}),undefined)
    assert.equal(f.open({section:'allowance',item:'old-request'}),undefined)
    assert.equal(useView.getState().screen,'home')
  } finally {f.close()}
})


test('Workload settings focus only the exact control; allowance navigation pins the current request without answering', () => {
  const f=fixture()
  try {
    const land=f.open({section:'workload',item:'dailyTokens'})!
    assert.equal(land(f.observe()),false)
    assert.equal(land.expectedOverlay,'detail-workload')
    assert.equal(land(f.observe()),false)
    assert.equal(f.active(),f.settingControl)
    assert.equal(land(f.observe()),true)
    assert.deepEqual(land.receipt,{tab:'work',project:null,section:'workload',item:'dailyTokens'})
    assert.equal(f.danger(),0)
  } finally {f.close()}
  const g=fixture()
  try {
    const land=g.open({section:'allowance',item:g.work.allowance.at})!
    assert.equal(land(g.observe()),false)
    assert.equal(g.active(),g.allowance)
    hostStore.setState({work:{...g.work,allowance:{...g.work.allowance,at:'replacement'}}})
    assert.equal(land(g.observe()),false,'the old focused button does not certify a replacement request')
    assert.equal(land.receipt,undefined)
    assert.equal(g.danger(),0)
  } finally {g.close()}
})


test('the exact tab, filter and mounted owner that opened a sheet must remain pinned', () => {
  for (const change of [(f: ReturnType<typeof fixture>) => f.tabs[1]!.click(), (f: ReturnType<typeof fixture>) => f.chooseOther()]) {
    const f = fixture()
    try {
      const land = f.open({section:'queue',item:f.row.key})!
      assert.equal(land(f.observe()),false)
      assert.equal(land.expectedOverlay,'detail-queue')
      change(f)
      assert.equal(land(f.observe()),false)
      assert.equal(land.receipt,undefined)
      assert.notEqual(f.active(),f.queueRow)
      assert.equal(f.danger(),0)
    } finally { f.close() }
  }
})

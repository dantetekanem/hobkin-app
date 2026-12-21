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
  const otherProject = sample.projects.find(project => project.slug !== row.slug)!
  const otherRow = sample.queue.find(candidate => candidate.slug === otherProject.slug) ?? { ...row, key: `look:${otherProject.slug}`, slug: otherProject.slug, project: otherProject.name, title: 'Other project work' }
  const runAgent = { id: 'work-run-1', title: 'Active worker', state: 'running' as const, kind: 'background' as const, work: { slug: row.slug!, item: 'item-1' } }
  const work = {...sample, enabled:false, agents:0, queue:[row, otherRow], queued:2, allowance:{at:'2026-01-01T00:00:00Z',limit:100,proposed:200,used:100}}
  hostStore.setState({link:'open',owner:{state:'live',limits:{images:0,imageBytes:0}},snapshotReady:true,snapshot:{...oldHost.snapshot,connection:'connected',runs:[runAgent]},work})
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
  const tabs = ['work','numbers'].map((name,index)=>mark({'data-ui-drive-tab':name,'aria-selected':String(index===0)},()=>tabs.forEach(tab=>tab.attributes['aria-selected']=String(tab.attributes['data-ui-drive-tab']===name))))
  const allowance = mark({'data-work-allowance':work.allowance.at},()=>danger++)
  const workloadButton = mark({},()=>{overlay=['detail-workload']})
  const settingControls = Object.fromEntries((['agents','autoPick','changesADay','dailyTokens','hours','shipFirst','reviewPulls'] as const).map(name => [name, mark({}, () => danger++)]))
  const settingRows = (['agents','autoPick','changesADay','dailyTokens','hours','shipFirst','reviewPulls'] as const).map(name => ({ ...mark({'data-setting':name}), contains:(node:unknown)=>node===settingControls[name], querySelector:()=>settingControls[name] }))
  const settingControl = settingControls.dailyTokens!
  const autoControl = settingControls.autoPick!
  const workload = {...mark({'data-ui-drive-overlay':'detail-workload'}),querySelectorAll:(selector:string)=>selector==='[data-setting]'?settingRows:[]}
  let holdButton: Mark | null = null
  let holdInlineButton: Mark | null = null
  const newButton = mark({},()=>{overlay=['detail-new-project']})
  const folderField = mark({'data-new-folder':''},()=>danger++)
  let fields: Mark[] = [folderField]
  const newSheet = {...mark({'data-ui-drive-overlay':'detail-new-project'}),querySelectorAll:(selector:string)=>selector==='input[data-new-folder]'?fields:[]}
  const queueButton = mark({},()=>{sheetAll = false; filter.attributes['data-work-queue-project']=selected().attributes['data-slug']!;overlay=['detail-queue']})
  const finishedChange=work.finished.flatMap(group=>group.changes)[0]!
  const finishedRow=mark({'data-change':finishedChange.key,'data-work-head':finishedChange.head??''},()=>danger++)
  const finishedArea={...mark({'data-work-section':'finished'}),querySelectorAll:(selector:string)=>selector==='[data-change]'?[finishedRow]:[]}
  const workingRow=mark({'data-agent-node':runAgent.id},()=>danger++)
  const workingArea={...mark({'data-work-section':'working'}),querySelectorAll:(selector:string)=>selector==='[data-agent-node]'?[workingRow]:[]}
  const previewRow=mark({'data-queue-row':row.key},()=>danger++)
  let pageQueueTone: 'done'|'refused'|null = 'done'
  let rowRespTone: 'done'|'refused'|null = 'refused'
  const pageResp=mark({'data-work-queue-response':'done'})
  const pageDismiss=mark({'data-work-queue-dismiss':''},()=>{pageQueueTone=null})
  const rowResp=mark({'data-work-queue-row-response':row.key,'data-work-queue-response-tone':'refused'})
  const queueArea={...mark({'data-work-section':'queue'}),querySelectorAll:(selector:string)=>selector==='[data-queue-row]'?[previewRow]:selector==='[data-work-queue-response]'?(pageQueueTone?[pageResp]:[]):selector==='[data-work-queue-dismiss]'?(pageQueueTone?[pageDismiss]:[]):selector==='[data-work-queue-row-response]'?(rowRespTone?[rowResp]:[]):[]}
  const queueRow = mark({'data-sheet-row':row.key,'data-work-queue-slug':row.slug!},()=>danger++)
  const otherQueueRow = mark({'data-sheet-row':otherRow.key,'data-work-queue-slug':otherRow.slug!},()=>danger++)
  let queueRows: Mark[] = [queueRow, otherQueueRow]
  let sheetAll = false
  const showAllButton = mark({'data-work-queue-show-all':''},()=>{sheetAll = true; filter.attributes['data-work-queue-project'] = ''})
  const closeQueueButton = mark({'data-work-queue-close':''},()=>{overlay = []})
  const sheetResp = mark({'data-work-queue-response':'done'})
  const sheetDismiss = mark({'data-work-queue-dismiss':''},()=>{pageQueueTone = null})
  const filter = mark({'data-work-queue-project':'','data-work-queue-signature':queueSignature(work.queue, work.queued)})
  const popup = { ...mark({'data-ui-drive-overlay':'detail-queue'}),querySelectorAll:(selector:string) => selector==='[data-work-queue-project]'?[filter]:selector==='[data-sheet-row]'?(filter.attributes['data-work-queue-project']?queueRows.filter(item=>item.attributes['data-work-queue-slug']===filter.attributes['data-work-queue-project']):queueRows):selector==='[data-work-queue-show-all]'?(selected().attributes['data-slug']&&!sheetAll?[showAllButton]:[]):selector==='[data-work-queue-close]'?[closeQueueButton]:selector==='[data-work-queue-response]'?(pageQueueTone?[sheetResp]:[]):selector==='[data-work-queue-dismiss]'?(pageQueueTone?[sheetDismiss]:[]):selector==='[data-work-queue-row-response]'?(rowRespTone?[rowResp]:[]):[] }
  const root = {...mark(),querySelectorAll:(selector:string) => selector==='[role="tab"][data-ui-drive-tab]'?tabs:selector==='[role="radio"][data-slug][aria-checked="true"]'?[selected()]:selector==='[role="radio"][data-slug]'?[radioAll,radioOne]:selector==='[data-work-queue]'?[queueButton]:selector==='[data-work-workload]'?[workloadButton]:selector==='[data-work-hold-setting]'?(holdButton?[holdButton]:[]):selector==='[data-work-hold-control]'?(holdInlineButton?[holdInlineButton]:[]):selector==='[data-work-allowance]'?[allowance]:selector==='[data-new-project]'?[newButton]:selector==='[data-work-section]'?[workingArea,queueArea,finishedArea]:[]}
  const content = {...mark(),querySelectorAll:(selector:string)=>selector==='[data-work-drive-root]'?[root]:[]}
  const page = {get activeElement(){return active},querySelectorAll:(selector:string) => selector==='[data-ui-drive-overlay]'?overlay.includes('detail-queue')?[popup]:overlay.includes('detail-workload')?[workload]:overlay.includes('detail-new-project')?[newSheet]:[]:selector.includes('[data-active-canvas-screen="work"]')?[content]:[] } as unknown as Document
  const queueContent = {...mark(),querySelectorAll:(selector:string)=>selector==='[data-review-queue]'?[root]:[]}
  const observe = ():UiDriveObservation => ({screen:useView.getState().screen,routeKey:useView.getState().screen,owner:overlay.length?null:useView.getState().screen==='reviews'?queueContent:content,visible:true,focus:active?'screen':null,overlay:overlay.length?'dialog':null,overlayStack:overlay,workSheet:overlay.length===1&&(overlay[0]==='detail-queue'||overlay[0]==='detail-workload'||overlay[0]==='detail-new-project')?overlay[0]:undefined,selection:null,controls:[]})
  const drawn = (node:Element|null|undefined):node is HTMLElement => !!node
  const setHolding = (kind: 'tokens'|'hours'|'cap'|'agents-busy'|'ship-first'|'auto-pick-off', settingKey: string) => {
    const current = hostStore.getState().work!
    hostStore.setState({ work: { ...current, enabled: true, allowance: null, holding: { kind, until: null, line: `Held by ${kind}` } } })
    if (kind === 'ship-first' || kind === 'auto-pick-off') {
      holdButton = null
      holdInlineButton = mark({ 'data-work-hold-control': settingKey }, () => danger++)
    } else {
      holdInlineButton = null
      holdButton = mark({ 'data-work-hold-setting': settingKey }, () => { overlay = ['detail-workload'] })
    }
    return holdInlineButton ?? holdButton
  }
  return {row,otherRow,runAgent,work,finishedChange,finishedRow,workingRow,previewRow,otherQueueRow,tabs,selected,observe,allowance,settingControl,settingControls,setHolding,chooseOther:()=>radioOne.click(),open:(action:Parameters<typeof openMountedWork>[0])=>openMountedWork(action,observe(),page,drawn,()=>true),active:()=>active,queueRow,danger:()=>danger,folderField,autoControl,clearResponse:()=>{pageQueueTone=null;rowRespTone=null},changeFields:(next:'absent'|'replaced'|'duplicate')=>{fields=next==='absent'?[]:next==='replaced'?[{...folderField}]:[folderField,{...folderField}]},cancelSheet:()=>{overlay=[]},duplicate:()=>{queueRows=[queueRow,{...queueRow}]},cover:()=>{overlay=['question']},close:()=>{hostStore.setState(oldHost,true);useView.setState(oldView,true)}}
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
    useView.getState().openProject(g.row.slug!)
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

test('New project lands on the actual folder input, never opening an OS chooser or taking a project', () => {
  const f=fixture()
  try {
    const before=hostStore.getState().work
    const land=f.open({section:'new-project'})!
    assert.equal(land(f.observe()),false)
    assert.equal(land.expectedOverlay,'detail-new-project')
    assert.equal(land(f.observe()),false)
    assert.equal(f.active(),f.folderField)
    assert.equal(land(f.observe()),true)
    assert.deepEqual(land.receipt,{tab:'work',project:null,section:'new-project'})
    assert.equal(hostStore.getState().work,before)
    assert.equal(f.danger(),0)
  } finally {f.close()}
  for (const change of ['absent','replaced','duplicate','cancel'] as const) {
    const f=fixture()
    try {
      const land=f.open({section:'new-project'})!
      assert.equal(land(f.observe()),false)
      assert.equal(land(f.observe()),false)
      if (change==='cancel') f.cancelSheet(); else f.changeFields(change)
      assert.equal(land(f.observe()),false,change)
      assert.equal(land.receipt,undefined)
      assert.equal(f.danger(),0)
      assert.equal(hostStore.getState().work?.enabled,false)
    } finally {f.close()}
  }
})

test('auto-pick native route focuses the offered switch without toggling it', () => {
  const f=fixture()
  try {
    const before=hostStore.getState().work
    const land=f.open({section:'workload',item:'autoPick'})!
    assert.equal(land(f.observe()),false)
    assert.equal(land(f.observe()),false)
    assert.equal(f.active(),f.autoControl)
    assert.equal(land(f.observe()),true)
    assert.deepEqual(land.receipt,{tab:'work',project:null,section:'workload',item:'autoPick'})
    assert.equal(hostStore.getState().work,before)
    assert.equal(f.danger(),0)
  } finally {f.close()}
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

/** Readiness's On Work link names the finished card, not the queue sheet or a review. */
test('exact Work finished card from a project section focuses the native card without applying its action',()=>{
  const f=fixture()
  try {
    useView.getState().openProject(f.finishedChange.slug)
    const land=f.open({section:'finished',item:f.finishedChange.key})!
    assert.equal(land(f.observe()),false)
    assert.equal(land(f.observe()),true)
    assert.deepEqual(land.receipt,{tab:'work',project:null,section:'finished',item:f.finishedChange.key,...(f.finishedChange.head?{head:f.finishedChange.head}:{})})
    assert.equal(f.active(),f.finishedRow);assert.equal(f.danger(),0)
  }finally{f.close()}
})

test('Reviews tab, working agent row, queue preview, temporary all-projects, response dismissal and close work without clicking row actions', () => {
  const f = fixture()
  try {
    const reviews = f.open({ tab: 'reviews' })!
    assert.equal(reviews.expectedRoute, 'reviews')
    assert.equal(useView.getState().screen, 'reviews')
    assert.equal(reviews(f.observe()), true)
    assert.deepEqual(reviews.receipt, { tab: 'reviews' })

    const working = f.open({ tab: 'work', section: 'working', item: f.runAgent.id })!
    assert.equal(working(f.observe()), false)
    assert.equal(working(f.observe()), true)
    assert.deepEqual(working.receipt, { tab: 'work', project: null, section: 'working', item: f.runAgent.id })
    assert.equal(f.active(), f.workingRow)

    const preview = f.open({ project: f.row.slug, section: 'queue', part: 'preview', item: f.row.key })!
    assert.equal(preview(f.observe()), false)
    assert.equal(preview(f.observe()), false)
    assert.equal(preview(f.observe()), true)
    assert.deepEqual(preview.receipt, { tab: 'work', project: f.row.slug, section: 'queue', part: 'preview', item: f.row.key })
    assert.equal(f.active(), f.previewRow)

    const rowResp = f.open({ section: 'queue', part: 'response', item: f.row.key })!
    assert.equal(rowResp(f.observe()), true)
    assert.deepEqual(rowResp.receipt, { tab: 'work', project: f.row.slug, section: 'queue', part: 'response', item: f.row.key, responseTone: 'refused', dismissible: false })

    const allProj = f.open({ section: 'queue', part: 'all-projects', item: f.otherRow.key })!
    assert.equal(allProj(f.observe()), false, 'opens queue sheet')
    assert.equal(allProj(f.observe()), false, 'clicks Show all projects inside sheet')
    assert.equal(allProj(f.observe()), false, 'focuses cross-project row')
    assert.equal(allProj(f.observe()), true)
    assert.deepEqual(allProj.receipt, { tab: 'work', project: f.row.slug, section: 'queue', part: 'all-projects', item: f.otherRow.key, sheetFilter: 'all' })
    assert.equal(f.active(), f.otherQueueRow)
    assert.equal(f.selected().attributes['data-slug'], f.row.slug, 'temporary sheet filter leaves page project chip untouched')

    const sheetResp = f.open({ section: 'queue', part: 'response' })!
    assert.equal(sheetResp(f.observe()), true)
    assert.deepEqual(sheetResp.receipt, { tab: 'work', project: f.row.slug, section: 'queue', part: 'response', responseTone: 'done', dismissible: true, sheet: true })

    const dismiss = f.open({ section: 'queue', part: 'dismiss-response' })!
    assert.equal(dismiss(f.observe()), false, 'clicks Done inside sheet')
    assert.equal(dismiss(f.observe()), true, 'verifies offered response is gone')
    assert.deepEqual(dismiss.receipt, { tab: 'work', project: f.row.slug, section: 'queue', part: 'dismiss-response', dismissed: true, responseTone: 'done', sheet: true })

    const noMore = f.open({ section: 'queue', part: 'dismiss-response' })!
    assert.equal(noMore(f.observe()), false, 'dismissing an absent response fails closed')

    const close = f.open({ section: 'queue', part: 'close' })!
    assert.equal(close(f.observe()), false, 'clicks Close')
    assert.equal(close(f.observe()), true, 'returns to Work with pinned project filter')
    assert.deepEqual(close.receipt, { tab: 'work', project: f.row.slug, section: 'queue', part: 'close', closed: true })
    assert.equal(f.selected().attributes['data-slug'], f.row.slug)
    assert.equal(f.open({ section: 'queue', part: 'close' }), undefined, 'closing when no sheet is open refuses')
    assert.equal(f.danger(), 0)
  } finally { f.close() }
})

test('every mounted workload setting and both sheet-backed and inline holds focus cleanly without mutating', () => {
  for (const name of ['agents','autoPick','changesADay','dailyTokens','hours','shipFirst','reviewPulls'] as const) {
    const f = fixture()
    try {
      const land = f.open({ section: 'workload', item: name })!
      assert.equal(land(f.observe()), false)
      assert.equal(land(f.observe()), false)
      assert.equal(f.active(), f.settingControls[name])
      assert.equal(land(f.observe()), true)
      assert.deepEqual(land.receipt, { tab: 'work', project: null, section: 'workload', item: name })
      assert.equal(f.danger(), 0)
    } finally { f.close() }
  }
  for (const [kind, settingKey] of [['tokens','dailyTokens'], ['hours','hours'], ['cap','changesADay'], ['agents-busy','agents']] as const) {
    const f = fixture()
    try {
      f.setHolding(kind, settingKey)
      const land = f.open({ section: 'hold' })!
      assert.equal(land(f.observe()), false)
      assert.equal(land.expectedOverlay, 'detail-workload')
      assert.equal(land(f.observe()), false)
      assert.equal(f.active(), f.settingControls[settingKey])
      assert.equal(land(f.observe()), true)
      assert.deepEqual(land.receipt, { tab: 'work', project: null, section: 'hold', item: settingKey })
      assert.equal(f.danger(), 0)
    } finally { f.close() }
  }
  for (const [kind, settingKey] of [['ship-first','shipFirst'], ['auto-pick-off','autoPick']] as const) {
    const f = fixture()
    try {
      const btn = f.setHolding(kind, settingKey)
      const land = f.open({ section: 'hold' })!
      assert.equal(land(f.observe()), false)
      assert.equal(land.expectedOverlay, undefined)
      assert.equal(f.active(), btn)
      assert.equal(land(f.observe()), true)
      assert.deepEqual(land.receipt, { tab: 'work', project: null, section: 'hold', item: settingKey })
      assert.equal(f.danger(), 0)
    } finally { f.close() }
  }
})

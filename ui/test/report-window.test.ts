import assert from 'node:assert/strict'
import { test } from 'node:test'
import { openMountedReport } from '../src/app/report-window.ts'
import type { UiDriveObservation } from '../src/app/ui-drive.ts'
import { useView } from '../src/app/view-store.ts'
import { useReports } from '../src/features/reports/store.ts'
import { commitReportPage, commitReportUndo } from '../src/features/reports/report-drive-binding.ts'
import type { Report } from '../src/features/reports/report.ts'
import { hostStore } from '../src/lib/host/client.ts'

function fixture() {
  const originalHost = hostStore.getState(), originalView = useView.getState()
  const a: Report = {id:'a', title:'Same title', body:'Long result one', short:'Short one', outcome:'completed'}
  const b: Report = {id:'b', title:'Same title', body:'Long result two', outcome:'completed'}
  const snapshot = {...originalHost.snapshot, connection:'connected' as const, reports:[a,b]}
  hostStore.setState({link:'open',owner:{state:'live',limits:{images:0,imageBytes:0}},snapshotReady:false,home:'/fixture/report-window'})
  hostStore.setState({snapshotReady:true,snapshot})
  useView.setState({screen:'home',trail:[]})
  let covered = false, cancelled = false, drawnPart = true, hiddenReader = false, expanded = false, toggleCount = 0
  let shown = a, shortShown: string|null = a.short!, bindingRelease = () => {}
  const mark = (attributes:Record<string,string> = {}) => ({isConnected:true, getAttribute:(key:string)=>attributes[key]??null, closest:()=>null, matches:()=>false, scrollIntoView:()=>{}, querySelectorAll:(_selector:string):unknown[]=>[]})
  const full = mark(), short = mark()
  const toggle = {...mark(),getAttribute:(key:string)=>key==='aria-expanded'?String(expanded):null,click:()=>{toggleCount++; expanded = !expanded}}
  const article = {...mark(), querySelectorAll:(selector:string)=>selector==='[data-report-drive-part="full"]'?(expanded||!shortShown?[full]:[]):selector==='[data-report-drive-part="short"]'?(shortShown?[short]:[]):selector==='button[data-ui-drive-control="report-full"]'?(shortShown?[toggle]:[]):[]}
  const readerPage = {...mark(),getAttribute:(key:string)=>key==='data-reader-page'?shown.id:null,querySelectorAll:(selector:string)=>selector==='[data-report-drive-page]'?[article]:[]}
  const reader = {...mark(),getAttribute:(key:string)=>key==='data-reader'?shown.id:null,querySelectorAll:(selector:string)=>selector==='[data-reader-page]'?[readerPage]:[]}
  const root = {...mark(),querySelectorAll:(selector:string)=>selector==='[data-reader]'?[reader]:selector==='[data-saved-run]'?(hiddenReader?[mark()]:[]):[]}
  const owner = {...mark(),querySelectorAll:(selector:string)=>selector==='[data-report-drive-root]'?[root]:[]}
  const page = {querySelectorAll:(selector:string)=>selector.includes('[data-active-canvas-screen="reports"]')?[owner]:[]} as unknown as Document
  const observe = ():UiDriveObservation => ({screen:useView.getState().screen,routeKey:useView.getState().screen,owner,visible:true,focus:null,overlay:covered?'dialog':null,selection:`reports:${shown.id}`,controls:[]})
  const drawn = (node:Element|null|undefined):node is HTMLElement => !!node
  const open = (id:string,part?:'full'|'short')=>openMountedReport({kind:'open-report',id,part},observe(),page,drawn,node=>drawnPart || node!==(full as unknown as HTMLElement),()=>!cancelled)
  const render = (row:Report, shortAtOpen = row.short??null) => {
    bindingRelease(); shown=row; shortShown=shortAtOpen
    bindingRelease=commitReportPage(article as unknown as HTMLElement,row,shortAtOpen,()=>render(row))
  }
  return {a,b,snapshot,open,observe,render,clicks:()=>toggleCount,cover:()=>{covered=true},cancel:()=>{cancelled=true},conceal:()=>{hiddenReader=true},obscurePart:()=>{drawnPart=false},close:()=>{bindingRelease();hostStore.setState(originalHost,true);useView.setState(originalView,true)}}
}

test('exact rendered body: wait for commitment, use native toggle once, preserve expansion without a flag',()=>{
  const f=fixture()
  try {
    const open=f.open('a','full')!
    assert.equal(open(f.observe()),false,'uncommitted page cannot attest')
    f.render(f.a)
    assert.equal(open(f.observe()),false,'click is not yet a rendered acknowledgment')
    assert.equal(f.clicks(),1)
    assert.equal(open(f.observe()),true)
    assert.deepEqual(open.receipt,{id:'a',part:'full'})
    const repeat=f.open('a')!
    assert.equal(repeat(f.observe()),true)
    assert.deepEqual(repeat.receipt,{id:'a',part:'full'})
    const short=f.open('a','short')!
    assert.equal(short(f.observe()),false)
    assert.equal(short(f.observe()),true)
    assert.deepEqual(short.receipt,{id:'a',part:'short'})
    assert.equal(f.clicks(),2)
  } finally {f.close()}
})

test('unknown or missing short refuses before selecting; same title cannot attest a different id',()=>{
  const f=fixture()
  try {
    assert.equal(f.open('b','short'),undefined)
    assert.equal(f.open('missing'),undefined)
    assert.equal(useView.getState().screen,'home')
    const open=f.open('b')!
    f.render(f.a)
    assert.equal(open(f.observe()),false)
    f.render(f.b)
    assert.equal(open(f.observe()),true)
    assert.deepEqual(open.receipt,{id:'b',part:'full'})
    assert.equal(f.clicks(),0)
  } finally {f.close()}
})

test('a saved short arriving during native reading is reopened only by an explicit short request',()=>{
  const f=fixture()
  try {
    const defaultOpen=f.open('a')!
    f.render(f.a,null) // Native reader was already open before the short arrived.
    assert.equal(defaultOpen(f.observe()),true)
    assert.deepEqual(defaultOpen.receipt,{id:'a',part:'full'})
    const short=f.open('a','short')!
    assert.equal(short(f.observe()),false,'explicit reopen waits for the short to be committed')
    assert.equal(short(f.observe()),true)
    assert.deepEqual(short.receipt,{id:'a',part:'short'})
    assert.equal(f.clicks(),0)
  } finally {f.close()}
})

test('a retained completion is replaced by the actual published row, never opened from an unpublished mapping',()=>{
  const f=fixture()
  try {
    const completion={...f.a,short:undefined}
    useReports.getState().open('a',completion)
    assert.equal(useReports.getState().inbox.reports[0],completion)
    const open=f.open('a','short')!
    f.render(completion)
    assert.equal(open(f.observe()),false,'the old native completion is not render evidence')
    assert.equal(useReports.getState().inbox.reports.find(row=>row.id==='a'),f.a)
    f.render(f.a)
    assert.equal(open(f.observe()),true)
    assert.deepEqual(open.receipt,{id:'a',part:'short'})
    const missing={...f.a,id:'missing'}
    useReports.getState().open(missing.id,missing)
    assert.equal(f.open(missing.id),undefined)
  } finally {f.close()}
})

test('an id duplicated in publication is ambiguous even if the native inbox can draw it',()=>{
  const f=fixture()
  try {
    hostStore.setState({snapshot:{...f.snapshot,reports:[f.a,{...f.a},f.b]}})
    assert.equal(f.open('a'),undefined)
    assert.equal(useView.getState().screen,'home')
  } finally {f.close()}
})

test('same id replacement, covered reader, lost ownership, hidden full and manual takeover cannot attest',()=>{
  for (const invalid of ['replace','remove','cover','cancel','conceal','obscurePart'] as const) {
    const f=fixture()
    try {
      const open=f.open('b','full')!
      f.render(f.b)
      if(invalid==='replace') hostStore.setState({snapshot:{...f.snapshot,reports:[f.a,{...f.b,body:'Replacement'}]}})
      else if(invalid==='remove') hostStore.setState({snapshot:{...f.snapshot,reports:[f.a]}})
      else f[invalid]()
      assert.equal(open(f.observe()),false, invalid)
      assert.equal(open.receipt,undefined)
    } finally {f.close()}
  }
})

test('delete steps through inline confirmation and succeeds even when the next report opens immediately',()=>{
  const originalHost = hostStore.getState(), originalView = useView.getState()
  const a: Report = {id:'a', title:'First', body:'One', outcome:'completed'}
  const b: Report = {id:'b', title:'Second', body:'Two', outcome:'completed'}
  const snapshot = {...originalHost.snapshot, connection:'connected' as const, reports:[a,b]}
  hostStore.setState({link:'open',owner:{state:'live',limits:{images:0,imageBytes:0}},snapshotReady:false,home:'/fixture/report-window-del'})
  hostStore.setState({snapshotReady:true,snapshot})
  useView.setState({screen:'reports',trail:[]})
  useReports.getState().open('a')
  let confirming = false, shown: Report | null = a, releaseUndo = () => {}, releasePage = () => {}
  const mark = (attributes:Record<string,string> = {}) => ({isConnected:true, getAttribute:(key:string)=>attributes[key]??null, closest:()=>null, matches:()=>false, scrollIntoView:()=>{}, querySelectorAll:(_selector:string):unknown[]=>[]})
  const full = mark()
  const undoButton = {...mark(), click: () => { const pending = useReports.getState().inbox.removed; if (pending) useReports.getState().undo(pending) }}
  const askButton = {...mark(), click: () => { confirming = true }}
  const confirmButton = {...mark(), click: () => {
    confirming = false
    useReports.getState().remove('a')
    useReports.getState().open('b')
    shown = b
    const pending = useReports.getState().inbox.removed
    if (pending) releaseUndo = commitReportUndo(undoButton as unknown as HTMLElement, pending)
  }}
  const article = {...mark(), querySelectorAll:(selector:string)=>selector==='[data-report-drive-part="full"]'?[full]:[]}
  const readerPage = {...mark(),getAttribute:(key:string)=>key==='data-reader-page'?shown?.id??null:null,querySelectorAll:(selector:string)=>selector==='[data-report-drive-page]'?[article]:[]}
  const reader = {...mark(),getAttribute:(key:string)=>key==='data-reader'?shown?.id??null:null,querySelectorAll:(selector:string)=>selector==='[data-reader-page]'?[readerPage]:selector==='button[data-report-drive-delete]'?(!confirming?[askButton]:[]):selector==='button[data-report-drive-delete-confirm]'?(confirming?[confirmButton]:[]):[]}
  const root = {...mark(),querySelectorAll:(selector:string)=>selector==='[data-reader]'&&shown?[reader]:selector==='button[data-report-drive-undo]'&&useReports.getState().inbox.removed?[undoButton]:[]}
  const owner = {...mark(),querySelectorAll:(selector:string)=>selector==='[data-report-drive-root]'?[root]:[]}
  const page = {querySelectorAll:(selector:string)=>selector.includes('[data-active-canvas-screen="reports"]')?[owner]:[]} as unknown as Document
  const observe = ():UiDriveObservation => ({screen:'reports',routeKey:'reports',owner,visible:true,focus:null,overlay:null,selection:shown?`reports:${shown.id}`:null,controls:[]})
  const drawn = (node:Element|null|undefined):node is HTMLElement => !!node
  releasePage = commitReportPage(article as unknown as HTMLElement, a, null)
  try {
    const del = openMountedReport({kind:'open-report',id:'a',navigation:'delete'}, observe(), page, drawn, ()=>true)!
    assert.equal(del(observe()), false, 'first click asks inline confirmation')
    assert.equal(confirming, true)
    assert.equal(del(observe()), false, 'second click confirms and stages deletion')
    assert.equal(del(observe()), true, 'observes pending-delete even with successor b open')
    assert.equal(del.receipt?.id, 'a')
    assert.equal(del.receipt?.part, 'pending-delete')

    const undo = openMountedReport({kind:'open-report',id:'a',navigation:'undo'}, observe(), page, drawn, ()=>true)!
    assert.equal(undo(observe()), false)
    assert.equal(undo(observe()), true)
    assert.deepEqual(undo.receipt, {id:'a', part:'undone'})
  } finally {
    releasePage(); releaseUndo()
    hostStore.setState(originalHost,true); useView.setState(originalView,true)
  }
})

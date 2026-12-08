import assert from 'node:assert/strict'
import { test } from 'node:test'
import { hostStore } from '../src/lib/host/client.ts'
import { useView } from '../src/app/view-store.ts'
import { openMountedLudicrous } from '../src/app/ludicrous-window.ts'
import type { UiDriveObservation } from '../src/app/ui-drive.ts'
import { SAMPLE_LUDICROUS } from '../src/features/work/ludicrous-sample.ts'
import { sampleWork } from '../src/features/work/sample.ts'

type Destination = Parameters<typeof openMountedLudicrous>[0]
function fixture(phase: 'building' | 'done' | 'plan-ready' | null) {
  const oldHost = hostStore.getState(), oldView = useView.getState()
  const work = sampleWork()
  const project = work.projects.find(project => project.state === 'chosen' && project.kind !== 'goal')!
  const run = phase ? { ...SAMPLE_LUDICROUS.run!, slug: project.slug, phase, pr: phase === 'done' ? {url:'https://example.invalid/example/pull/1',draft:true} : null } : null
  const ludicrous = {...SAMPLE_LUDICROUS,run}
  const checkout = `/fixture/checkout/${project.slug}`
  const snapshot = {...oldHost.snapshot,connection:'connected' as const,work:{projects:[{slug:project.slug,path:checkout}]}}
  hostStore.setState({link:'open',owner:{state:'live',limits:{images:0,imageBytes:0}},snapshotReady:true,snapshot,work,ludicrous,home:'/fixture'})
  useView.setState({screen:'home',trail:[]})
  let active: unknown = null, cover = false, visible = true, selected = '', danger = 0
  function mark(attributes: Record<string,string> = {}) {
    const node = {attributes,isConnected:true,getAttribute:(attribute:string)=>attributes[attribute]??null,closest:()=>null,matches:()=>false,scrollIntoView:()=>{},focus:()=>{active=node},click:()=>{danger++}}
    return node
  }
  const summary = mark()
  const result = mark({href:run?.pr?.url??'', 'data-ludicrous-result':String(run?.pr?.draft)})
  const picker = {...mark(),value:'',options:[{value:project.slug,disabled:false}],focus:()=>{active=picker},dispatchEvent:()=>{selected=picker.value;return true}}
  let results = run?.pr ? [result] : []
  const root = {...mark({'data-ludicrous-run':run?.id??'','data-ludicrous-phase':run?.phase??'','data-ludicrous-run-project':run?.slug??''}),getAttribute:(attr:string):string|null => attr==='data-ludicrous-draft-project'?selected:root.attributes[attr as keyof typeof root.attributes]??null,querySelectorAll:(selector:string)=>selector==='[data-ludicrous-run-summary]'?[summary]:selector==='a[data-ludicrous-result]'?results:selector==='select[data-ludicrous-project]'?[picker]:[]}
  const owner = {...mark(),querySelectorAll:(selector:string)=>selector==='[data-ludicrous-drive-root]'?[root]:[]}
  const page = {get activeElement(){return active},querySelectorAll:(selector:string)=>selector.includes('[data-active-canvas-screen="ludicrous"]')?[owner]:[]} as unknown as Document
  const observe = ():UiDriveObservation => ({screen:useView.getState().screen,routeKey:useView.getState().screen,owner:cover||!visible?null:owner,visible,focus:active?'screen':null,overlay:cover?'dialog':null,overlayStack:cover?['question']:[],selection:null,controls:[]})
  const drawn = (node:Element|null|undefined):node is HTMLElement => !!node
  return {work,run,project,checkout,snapshot,ludicrous,observe,open:(action:Destination)=>openMountedLudicrous(action,observe(),page,drawn,()=>true),picker,danger:()=>danger,cover:()=>{cover=true},hide:()=>{visible=false},duplicate:()=>{results=[result,result]},stale:()=>{root.attributes['data-ludicrous-phase']='wrong'},changeResult:(url:string)=>{result.attributes.href=url},close:()=>{hostStore.setState(oldHost,true);useView.setState(oldView,true)}}
}

test('open preflight only picks the exact rendered project and retains Back without changing work', () => {
  const f=fixture(null)
  try {
    assert.equal(f.open({project:'missing'}),undefined)
    assert.equal(useView.getState().screen,'home')
    const open=f.open({project:f.project.slug})!
    assert.equal(open(f.observe()),false,'draft selection must be observed separately')
    assert.equal(open(f.observe()),false,'focus must be observed separately')
    assert.equal(open(f.observe()),true)
    assert.deepEqual(open.receipt,{source:'preflight',project:f.project.slug})
    assert.equal(hostStore.getState().work,f.work)
    assert.equal(hostStore.getState().ludicrous,f.ludicrous)
    assert.equal(f.danger(),0)
    useView.getState().back()
    assert.equal(useView.getState().screen,'home')
  } finally {f.close()}
})

test('dashboard opens the existing exact run without touching approval choices or result links', () => {
  const f=fixture('plan-ready')
  try {
    assert.equal(f.open({run:'missing'}),undefined)
    assert.equal(f.open({phase:'done'}),undefined)
    assert.equal(f.open({source:'preflight',project:f.project.slug}),undefined)
    const open=f.open({})!
    assert.equal(open(f.observe()),true)
    assert.deepEqual(open.receipt,{source:'run',run:f.run!.id,phase:'plan-ready',project:f.project.slug})
    assert.equal(f.danger(),0)
    assert.equal(hostStore.getState().ludicrous,f.ludicrous)
  } finally {f.close()}
})

test('final result metadata must match a unique rendered anchor and live exact run without clicking', () => {
  const f=fixture('done')
  try {
    const open=f.open({run:f.run!.id})!
    assert.equal(open(f.observe()),true)
    assert.deepEqual(open.receipt,{source:'run',run:f.run!.id,phase:'done',project:f.project.slug,result:f.run!.pr})
    assert.equal(f.danger(),0)
    f.changeResult('https://example.invalid/different')
    assert.equal(open(f.observe()),false,'rendered anchor must match authoritative result')
    assert.equal(open.receipt,undefined)
    f.changeResult(f.run!.pr!.url)
    f.duplicate()
    assert.equal(open(f.observe()),false)
    assert.equal(open.receipt,undefined)
  } finally {f.close()}
  const g=fixture('done')
  try {
    const unsafe = 'https://example.invalid/fixture/pull/1?secret=hidden'
    hostStore.setState({ludicrous:{...g.ludicrous,run:{...g.run!,pr:{url:unsafe,draft:true}}}})
    g.changeResult(unsafe)
    const open=g.open({run:g.run!.id})!
    assert.equal(open(g.observe()),false,'even exact rendered links cannot disclose credential-like query data')
    assert.equal(open.receipt,undefined)
    assert.equal(g.danger(),0)
  } finally {g.close()}
})

test('no live dashboard state or named registration never navigates from Home', () => {
  const f=fixture(null)
  try {
    hostStore.setState({snapshot:{...f.snapshot,work:{projects:[]}}})
    assert.equal(f.open({project:f.project.slug}),undefined)
    hostStore.setState({ludicrous:null})
    assert.equal(f.open({}),undefined)
    assert.equal(useView.getState().screen,'home')
  } finally {f.close()}
})

test('covered, hidden, stale render, run replacement and epoch reset refuse a landing', () => {
  for (const block of ['cover','hide'] as const) {
    const f=fixture('building')
    try { f[block](); assert.equal(f.open({}),undefined) } finally {f.close()}
  }
  for (const block of ['stale','replace','reset','cover','checkout','disconnect'] as const) {
    const f=fixture('building')
    try {
      const open=f.open({})!
      if (block==='replace') hostStore.setState({ludicrous:{...f.ludicrous,run:{...f.run!,id:'new'}}})
      else if (block==='reset') hostStore.setState({epoch:hostStore.getState().epoch+1})
      else if (block==='checkout') hostStore.setState({snapshot:{...f.snapshot,work:{projects:[{slug:f.project.slug,path:f.checkout+'-replacement'}]}}})
      else if (block==='disconnect') hostStore.setState({link:'lost'})
      else f[block]()
      assert.equal(open(f.observe()),false)
      assert.equal(open.receipt,undefined)
      assert.equal(f.danger(),0)
    } finally {f.close()}
  }
})

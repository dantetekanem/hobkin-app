import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { createElement } from 'react'
import type { HobkinSummary } from '#shared/protocol/hobkins.ts'

// Each renderer needs an isolated host store, DOM and motion stubs.
const mode = process.env.HOBKIN_ACTIVITY_FIXTURE
if (!mode) {
  for (const renderer of ['ordinary', 'windowed', 'bundled']) test('live activity appears beside normal turns: ' + renderer, async () => {
    const {stdout, stderr} = await promisify(execFile)(process.execPath, ['test', fileURLToPath(import.meta.url)], {
      env: { PATH: process.env.PATH, HOBKIN_ACTIVITY_FIXTURE: renderer },
    })
    assert.match(stdout + stderr, /1 pass/)
  })
} else test('a mounted durable pane follows only its own revisions and never starts a turn', async () => {
  const { createStore } = await import('zustand/vanilla')
  const { initialHostState } = await import('../src/lib/host/state.ts')
  const { mountView, passing, readViews } = await import('./view-draws.ts')
  const realMotion = await import('motion/react')
  const tags = new Map<string, (props: Record<string, unknown>) => ReturnType<typeof createElement>>()
  readViews({
    'motion/react': { ...realMotion, AnimatePresence: passing, motion: new Proxy({}, {
      get: (_target, tag: string) => {
        if (!tags.has(tag)) tags.set(tag, ({ initial: _initial, animate: _animate, exit: _exit, transition: _transition, layout: _layout, ...props }) => createElement(tag, props))
        return tags.get(tag)
      },
    }) },
    'components/ui/tooltip.tsx': { TooltipProvider: passing, Tooltip: passing, TooltipTrigger: ({ render }: { render: React.ReactNode }) => render, TooltipContent: () => null },
  })
  const id = 'a1234567'
  const then = new Date(1_700_000_000_000).toISOString()
  const hobkin: HobkinSummary = {id, title:'Artist', createdAt:then, cwd:'/project', turns:1, state:'waiting', run:null,
    engine:{kind:'tier',tier:'mid'}, last:{status:'completed',said:'Normal reply',at:then}, waiting:null }
  const turn = {n:1,run:'hobkin:'+id+':1',asked:'Normal request',askedAt:then,status:'completed',reply:'Normal reply',error:null,endedAt:then}
  const slices = (revision: string, other = 'first') => ({ studio: { agentActivity: { [id]:revision, b1234567:other } } })
  const store = createStore(() => initialHostState)
  store.setState({home:'/fixture',link:'open',model:'live',snapshotReady:true,owner:{state:'live',limits:{images:4,imageBytes:1}},
    snapshot:{connection:'connected',hobkins:[hobkin]},slices:slices('initial'),
    integrationCatalog: mode === 'bundled' ? [{id:'studio',name:'Studio',line:'Work',running:true,experimental:true,agentActivity:true}] : null,
    reviewedScreens: mode === 'bundled' ? [] : [{id:'studio',integration:'studio',label:'Studio',line:'Work',keywords:[],url:'http://127.0.0.1:1234',agentActivity:true}]})
  const calls: string[] = []
  const step = {key:'step',kind:'step',text:'Accepted invitation',title:'First day',at:Date.now()-1000}
  let late!: (answer: unknown) => void
  const delayed = new Promise<unknown>(resolve => { late = resolve })
  let version = 'initial'
  const connection = {send:() => true, command:async (name:string,args:{id:string}) => {
    calls.push(name)
    if (name === 'hobkin.read') return { hobkin, turns:[turn] }
    if (name === 'schedule.runs') return { schedules:[] }
    if (name === 'slash.list') return { commands:[] }
    if (name === 'studio.agent-activity') {
      assert.equal(args.id,id)
      if (version === 'late') return delayed
      const working = version === 'initial'
      return {id,items:[step,{...step,key:version,kind:working?'working':'reply',text:working?'Writing a reply':'Published reply'}]}
    }
    throw Error(name)
  }}
  class NoLayoutObserver { observe() {} disconnect() {} unobserve() {} }
  Object.assign(globalThis, { __hobkinHost: {store, connection, holds:0}, MutationObserver:NoLayoutObserver,
    ResizeObserver:NoLayoutObserver, requestAnimationFrame:(cb:FrameRequestCallback) => setTimeout(()=>cb(performance.now()),0),
    cancelAnimationFrame:clearTimeout, localStorage:{getItem:(key:string) => key === 'hobkin:windowed-steps' && mode === 'windowed' ? 'on' : null, setItem() {}} })
  const { HobkinBeside } = await import('../src/features/hobkins/HobkinScreen.tsx')
  const mounted = await mountView(() => {
    Object.assign(document, {documentElement:document.body,visibilityState:'visible'})
    Object.assign(window, {addEventListener(){},removeEventListener(){}, clearTimeout, setTimeout, requestAnimationFrame, cancelAnimationFrame, ResizeObserver})
    if (mode === 'windowed') {
      const node = Object.getPrototypeOf(document.body)
      Object.defineProperties(node, {
        children: {get(this: HTMLElement) { return Array.from(this.childNodes).filter(n=>n.nodeType===1) }},
        offsetWidth: {value:800}, offsetHeight: {get(this: HTMLElement) { return this.tagName==='LI'?50:800 }},
        clientWidth: {value:800},
      })
      const make = document.createElement.bind(document)
      document.createElement = ((tag: string) => Object.assign(make(tag), {clientHeight:800, scrollHeight:800})) as typeof document.createElement
    }
    return createElement(HobkinBeside, {id})
  }, true)
  const {container,change} = mounted
  const shown = () => container.textContent ?? ''
  try {
    assert.match(shown(), /Normal reply/)
    assert.match(shown(), /Accepted invitation/)
    assert.match(shown(), /Writing a reply/)
    assert.match(shown(), /First day/)
    await change(() => store.setState({slices:slices('initial','second')}))
    assert.equal(calls.filter(s=>s==='studio.agent-activity').length,1)
    await change(() => { version='late'; store.setState({slices:slices(version)}) })
    await change(() => { version='sent'; store.setState({slices:slices(version)}) })
    await change(() => late({id,items:[step]}))
    assert.equal(shown().split('Published reply').length,2)
    assert.doesNotMatch(shown(), /Writing a reply/)
    assert.ok(container.querySelector('textarea[data-chat-draft-target="durable:a1234567"]'))
    await change(() => store.setState({link:'lost'}))
    await change(() => store.setState({link:'open'}))
    assert.equal(shown().split('Published reply').length,2)
    await change(() => store.setState({reviewedScreens:[], integrationCatalog:[]}))
    assert.doesNotMatch(shown(), /Accepted invitation|Published reply/)
    assert.match(shown(), /Normal reply/)
    assert.ok(!calls.includes('hobkin.say'))
  } finally { await mounted.unmount() }
})

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement, useCallback, useState } from 'react'
import { PanelButton } from '../src/features/canvas-panel/PanelButton.tsx'
import { CanvasToolbarContext } from '../src/features/canvas-panel/toolbar.tsx'
import { inspectBrowserChrome, useBrowserChrome } from '../src/features/canvas-panel/browser-chrome.ts'
import { formatBrowserChrome, isBrowserChromeAction, matchesBrowserChrome, matchesBrowserChromeView } from '../../packages/hobkin/src/cli/browser-chrome-contract.mjs'
import { mountView } from './view-draws.ts'
import { mkdtemp, mkdir, writeFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
// @ts-expect-error Public JS CLI module has no declaration.
import { runBrowserCommand, parseBrowserArgs } from '../../packages/hobkin/src/cli/browser.mjs'

test('mounted native input and password button expose only focus or human handoff; unavailable stays unavailable', async () => {
  const scope = {owner: 'main', key: 'local-content'}
  const requests: string[] = []
  let visible = true
  function Address() {
    const ref = useBrowserChrome<HTMLInputElement>('address', true)
    return createElement('input', {ref, defaultValue:'synthetic-private-value'})
  }
  const globals = Object.fromEntries(['window','IS_REACT_ACT_ENVIRONMENT'].map(key => [key,Object.getOwnPropertyDescriptor(globalThis,key)]))
  const mount = await mountView(() => createElement(CanvasToolbarContext.Provider, {value:scope},
    createElement(Address), createElement(PanelButton, {label:'Fill with 1Password', browserPasswordReady:true, onClick:()=>requests.push('password'),children:null})))
  const status = {kind:'browser-chrome',op:'status',owner:'main'} as const
  const inspect = () => inspectBrowserChrome(status, 'main',scope.key,()=>visible,()=>true,'window')
  try {
    const first = inspect()
    assert.ok(typeof first === 'object' && matchesBrowserChrome(status, first))
    assert.deepEqual(first.controls.map(row=>row.state),['focus','human-only','unavailable','unavailable','unavailable','unavailable'])
    assert.ok(!formatBrowserChrome(status, first).includes('synthetic-private-value'))
    const password = {kind:'browser-chrome',op:'handoff',owner:'main',revision:first.revision,control:'password'} as const
    const handoff = inspectBrowserChrome(password,'main',scope.key,()=>true,()=>true,'window')
    assert.ok(matchesBrowserChrome(password,handoff))
    assert.equal(requests.length,0)
    assert.equal(inspectBrowserChrome({...password,control:'file'},'main',scope.key,()=>true,()=>true,'window'),'unavailable')
    assert.equal(inspectBrowserChrome(password,'main',scope.key,()=>true,()=>false,'window'),'stale')
    const node = mount.container.querySelector('input')!
    node.focus = () => { Object.assign(node.ownerDocument,{activeElement:node}); requests.push('focus') }
    const address = {...password,control:'address'} as const
    const focused = inspectBrowserChrome(address,'main',scope.key,()=>true,()=>true,'window')
    assert.ok(matchesBrowserChrome(address,focused))
    assert.deepEqual(requests,['focus'])
    assert.equal(inspectBrowserChrome(address,'main',scope.key,()=>true,()=>true,'window'),'stale')
    assert.equal(node.value,'synthetic-private-value')
    visible=false
    const hidden=inspect(); assert.ok(typeof hidden === 'object' && hidden.controls.every(row=>row.state==='unavailable'))
    assert.ok(!matchesBrowserChrome(status,{...first,url:'https://example.invalid'}))
    const view = {screen:'canvas',revision:1,visible:true,focus:null,overlay:null,selection:'main',browserChrome:first}
    assert.ok(matchesBrowserChromeView(status,view))
    assert.ok(!matchesBrowserChromeView(status,{...view,selection:'durable:12345678'}))
    assert.ok(!matchesBrowserChromeView(status,{...view,canvasToolbar:{}}))
  } finally {
    await mount.unmount()
    for(const [key, descriptor] of Object.entries(globals)) {if(descriptor)Object.defineProperty(globalThis,key,descriptor);else Reflect.deleteProperty(globalThis,key)}
  }
  visible=true
  const gone=inspect(); assert.ok(typeof gone==='object' && gone.controls.every(row=>row.state==='unavailable'))
})

test('dismissal is an owner-bound single-use local action on the exact visible mounted button', async () => {
  const scope = {owner:'main', key:'dismissible-fixture'}
  let visible = true
  let choicesVisible = true
  let noticeVisible = true
  function Fixture() {
    const [choices, setChoices] = useState(choicesVisible)
    const [notice, setNotice] = useState(noticeVisible)
    const dismissChoices = useCallback(() => { choicesVisible = false; setChoices(false) }, [])
    const dismissNotice = useCallback(() => { noticeVisible = false; setNotice(false) }, [])
    const choicesRef = useBrowserChrome<HTMLButtonElement>('dismiss-choices', visible && choices, dismissChoices)
    const noticeRef = useBrowserChrome<HTMLButtonElement>('dismiss-status', visible && notice, dismissNotice)
    return createElement('div', null,
      choices ? createElement('button', {ref:choicesRef, type:'button', 'aria-label':'Dismiss local chooser'}) : null,
      notice ? createElement('button', {ref:noticeRef, type:'button', 'aria-label':'Dismiss local notice'}) : null)
  }
  const globals = Object.fromEntries(['window','IS_REACT_ACT_ENVIRONMENT'].map(key => [key,Object.getOwnPropertyDescriptor(globalThis,key)]))
  const mount = await mountView(() => createElement(CanvasToolbarContext.Provider, {value:scope}, createElement(Fixture)))
  let originalMounted = true
  const status = {kind:'browser-chrome',op:'status',owner:'main'} as const
  const inspect = (mayAct:()=>boolean = () => true) => inspectBrowserChrome(status,'main',scope.key,()=>visible,mayAct,'fixture-window')
  const dismiss = (control:'dismiss-choices'|'dismiss-status', revision:string) => ({kind:'browser-chrome',op:'dismiss',owner:'main',control,revision} as const)
  try {
    const first = inspect()
    assert.ok(typeof first === 'object')
    assert.deepEqual(first.controls.map(row=>row.state),['unavailable','unavailable','unavailable','unavailable','dismiss-only','dismiss-only'])
    const choices = dismiss('dismiss-choices',first.revision)
    assert.ok(isBrowserChromeAction(choices))
    assert.ok(!isBrowserChromeAction({...choices,op:'handoff'}))
    assert.ok(!isBrowserChromeAction({...choices,control:'address'}))
    assert.equal(inspectBrowserChrome(choices,'other-owner',scope.key,()=>visible,()=>true,'fixture-window'),'unavailable')
    visible = false
    assert.equal(inspectBrowserChrome(choices,'main',scope.key,()=>visible,()=>true,'fixture-window'),'stale')
    const covered = inspect()
    assert.ok(typeof covered === 'object')
    assert.ok(covered.controls.every(row=>row.state==='unavailable'))
    visible = true
    const fresh = inspect()
    assert.ok(typeof fresh === 'object')
    assert.equal(inspectBrowserChrome(choices,'main',scope.key,()=>visible,()=>true,'fixture-window'),'stale')
    const choicesAction = dismiss('dismiss-choices',fresh.revision)
    assert.equal(inspectBrowserChrome(choicesAction,'main',scope.key,()=>visible,()=>false,'fixture-window'),'stale')
    assert.equal(choicesVisible,true)
    const resultHolder: {value:ReturnType<typeof inspectBrowserChrome>} = {value:'unavailable'}
    await mount.change(() => {
      const current = inspect()
      assert.ok(typeof current === 'object')
      resultHolder.value = inspectBrowserChrome(dismiss('dismiss-choices',current.revision),'main',scope.key,()=>visible,()=>true,'fixture-window')
    })
    const result = resultHolder.value
    if (typeof result !== 'object') throw new Error('Dismissal did not return a receipt.')
    assert.ok(matchesBrowserChrome(choicesAction,result))
    assert.equal(result.receipt?.status,'dismissed-local-state')
    assert.equal(choicesVisible,false)
    assert.equal(inspectBrowserChrome(dismiss('dismiss-choices',fresh.revision),'main',scope.key,()=>visible,()=>true,'fixture-window'),'stale')
    const afterChoices = inspect()
    assert.ok(typeof afterChoices === 'object')
    assert.equal(afterChoices.controls[4]?.state,'unavailable')
    assert.equal(afterChoices.controls[5]?.state,'dismiss-only')
    const noticeAction = dismiss('dismiss-status',afterChoices.revision)
    await mount.unmount()
    originalMounted = false
    assert.equal(inspectBrowserChrome(noticeAction,'main',scope.key,()=>true,()=>true,'fixture-window'),'stale')

    // A replacement node under the same owner/content does not inherit the prior instance's receipt.
    choicesVisible = false
    noticeVisible = true
    const replacement = await mountView(() => createElement(CanvasToolbarContext.Provider, {value:scope}, createElement(Fixture)))
    try {
      assert.equal(inspectBrowserChrome(noticeAction,'main',scope.key,()=>true,()=>true,'fixture-window'),'stale')
      const replaced = inspect()
      assert.ok(typeof replaced === 'object' && replaced.controls[5]?.state==='dismiss-only')
      const expired = dismiss('dismiss-status',replaced.revision)
      assert.equal(inspectBrowserChrome(expired,'main',scope.key,()=>true,()=>false,'fixture-window'),'stale')
      assert.equal(noticeVisible,true)
      const current = inspect()
      assert.ok(typeof current === 'object')
      const dismissedHolder: {value:ReturnType<typeof inspectBrowserChrome>} = {value:'unavailable'}
      await replacement.change(() => { dismissedHolder.value = inspectBrowserChrome(dismiss('dismiss-status',current.revision),'main',scope.key,()=>true,()=>true,'fixture-window') })
      const dismissed = dismissedHolder.value
      if (typeof dismissed !== 'object') throw new Error('Replacement dismissal did not return a receipt.')
      assert.equal(dismissed.receipt?.status,'dismissed-local-state')
      assert.equal(noticeVisible,false)
    } finally {
      await replacement.unmount()
    }
  } finally {
    if (originalMounted) await mount.unmount()
    for(const [key, descriptor] of Object.entries(globals)) {if(descriptor)Object.defineProperty(globalThis,key,descriptor);else Reflect.deleteProperty(globalThis,key)}
  }
})


test('public app chrome CLI uses only closed UI requests over a synthetic mounted address', async () => {
  const root = await mkdtemp(join(tmpdir(), 'hobkin-chrome-'))
  const scope = {owner:'main', key:'public-fixture'}
  function Address() {
    const ref = useBrowserChrome<HTMLInputElement>('address', true)
    return createElement('input',{ref,defaultValue:'synthetic-hidden'})
  }
  const globals = Object.fromEntries(['window','IS_REACT_ACT_ENVIRONMENT'].map(key => [key,Object.getOwnPropertyDescriptor(globalThis,key)]))
  const mount = await mountView(() => createElement(CanvasToolbarContext.Provider, {value:scope}, createElement(Address)))
  try {
    const canonical = await realpath(root)
    await mkdir(join(root,'client'))
    await writeFile(join(root,'client','host.json'),JSON.stringify({port:12345,token:'fixture-token'}))
    const calls:string[]=[]
    const node=mount.container.querySelector('input')!
    node.focus=()=>{Object.assign(node.ownerDocument,{activeElement:node});calls.push('focus')}
    const fetchImpl=async(url:string,init:RequestInit)=>{
      assert.equal(url,'http://127.0.0.1:12345/ui/run')
      const {action}=JSON.parse(String(init.body))
      assert.ok(isBrowserChromeAction(action))
      calls.push(action.op)
      const browserChrome=inspectBrowserChrome(action,'main',scope.key,()=>true,()=>true,'fixture-window')
      assert.ok(typeof browserChrome==='object')
      return new Response(JSON.stringify({ok:true,windowId:'fixture',home:canonical,view:{screen:'canvas',revision:1,visible:true,focus:null,overlay:null,selection:'main',browserChrome}}))
    }
    const result=await runBrowserCommand(root,['--main','toolbar','address'],{env:{},fetchImpl})
    assert.match(result.text,/Address field focused for the human/)
    assert.deepEqual(calls,['status','handoff','focus'])
    assert.equal(node.value,'synthetic-hidden')
    assert.ok(!result.text.includes(node.value))
    assert.deepEqual(await parseBrowserArgs(['--main','read','--text']),{help:false,target:'canvas',json:false,hobkin:undefined,main:true,input:{target:'canvas',do:'read',what:'text'}})
    await assert.rejects(runBrowserCommand(root,['toolbar','address'],{env:{},fetchImpl}),/Usage/)
    assert.deepEqual(calls,['status','handoff','focus'])
  } finally {
    await mount.unmount()
    for(const [key, descriptor] of Object.entries(globals)) {if(descriptor)Object.defineProperty(globalThis,key,descriptor);else Reflect.deleteProperty(globalThis,key)}
    await rm(root,{recursive:true,force:true})
  }
})

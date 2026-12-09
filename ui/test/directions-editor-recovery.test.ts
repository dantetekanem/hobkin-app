import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, mkdir, writeFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseUiDrive, runUiDrive } from 'hobkin/src/cli/ui-drive.mjs'
import { createUiDrive, type UiDriveObservation } from '../src/app/ui-drive.ts'
import type { DirectionsEditorReceipt } from 'hobkin/src/cli/directions-editor-contract.mjs'
import { createContext, createElement, useContext, type ButtonHTMLAttributes, type ReactNode } from 'react'
import type { DirectionsFile } from '#shared/protocol/directions.ts'
import { useChat } from '../src/features/chat/chat-store.ts'
import { mountView, readViews } from './view-draws.ts'
import { hostStore } from '../src/lib/host/client.ts'
import { HostConnection } from '../src/lib/host/connection.ts'
import { initialHostState } from '../src/lib/host/state.ts'
import { parseDirectionsEditorArgs, isDirectionsEditorReceipt } from 'hobkin/src/cli/directions-editor-contract.mjs'

const ModalRequest = createContext<((open: boolean) => void) | null>(null)

// The plain-node renderer has no browser portal or paint. This shell keeps the real editor and close callback mounted,
// and labels its centered-modal geometry as simulated rather than claiming native popup rendering.
function Dialog({ open, onOpenChange, children }: { open: boolean; onOpenChange: (open: boolean) => void; children: ReactNode }) {
  return createElement(ModalRequest.Provider, { value: onOpenChange },
    createElement('div', { 'data-simulated-geometry': 'centered-modal', 'data-open': String(open) }, open ? children : null))
}
function DialogContent({ children, ...attrs }: { children: ReactNode; 'data-directions-editor-panel'?: string }) {
  const request = useContext(ModalRequest)
  return createElement('div', { 'data-dialog-content': 'settings-directions', 'data-directions-editor-panel': attrs['data-directions-editor-panel'], role: 'dialog' }, children,
    createElement('button', { type: 'button', 'aria-label': 'Dismiss directions', 'data-slot': 'dialog-close', onClick: () => request?.(false) }, 'Dismiss'))
}
const DialogHeader = ({ children }: { children: ReactNode }) => createElement('header', null, children)
const DialogTitle = ({ children }: { children: ReactNode }) => createElement('h2', null, children)
const DialogDescription = ({ children }: { children: ReactNode }) => createElement('p', null, children)
const Button = ({ children, ...props }: ButtonHTMLAttributes<HTMLButtonElement>) => createElement('button', props, children)
const Kbd = ({ children }: { children: ReactNode }) => createElement('kbd', null, children)

readViews({
  'components/ui/button.tsx': { Button },
  'components/ui/dialog.tsx': { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle },
  'components/ui/kbd.tsx': { Kbd },
  'lib/host/index.ts': { useHasHost: () => true },
  'lib/utils.ts': { cn: (...parts: unknown[]) => parts.filter(Boolean).join(' ') },
})

const { DirectionsSection } = await import('../src/features/settings/DirectionsTile.tsx')
type Node = Awaited<ReturnType<typeof mountView>>['container']
type CommandCall = [string, unknown]
const baseline: DirectionsFile = {
  path: '/synthetic-home/AGENTS.md',
  text: 'Synthetic baseline direction.\n',
  version: 'fixture-version-1',
  exists: true,
}
const changedOnDisk: DirectionsFile = {
  path: baseline.path,
  text: 'Synthetic newer host direction.\n',
  version: 'fixture-version-2',
  exists: true,
}
const syntheticHome = '/synthetic-home'

function find(root: Node, predicate: (node: Node) => boolean): Node | undefined {
  if (predicate(root)) return root
  for (const child of root.childNodes) {
    const match = find(child, predicate)
    if (match) return match
  }
}
function button(root: Node, label: string): Node {
  const found = find(root, node => node.tagName === 'BUTTON' && (node.textContent.trim() === label || node.attributes['aria-label'] === label))
  if (!found) throw Error(`Cannot find button: ${label}`)
  return found
}
function enterText(target: Node, value: string): void {
  target.value = value
  // view-draws intentionally implements only a small DOM event surface; invoke the mounted textarea's React onChange
  // prop directly so the real editor handler still receives the synthetic input.
  const props = Object.entries(target).find(([key]) => key.startsWith('__reactProps$'))?.[1] as { onChange?: (event: { currentTarget: Node; target: Node }) => void } | undefined
  if (!props?.onChange) throw Error('The mounted directions textarea has no React change handler')
  props.onChange({ currentTarget: target, target })
}
function field(root: Node): Node {
  const found = find(root, node => node.tagName === 'TEXTAREA' && node.attributes['aria-label'] === "hobkin's directions")
  if (!found) throw Error('Cannot find the mounted directions editor')
  return found
}
function openHostFixture() {
  hostStore.setState({ ...initialHostState, link: 'open', snapshotReady: true, home: syntheticHome, epoch: 41 }, true)
}

// All reads and writes below are synthetic command replies; this fixture never reads a file or real settings.
test('mounted Settings directions keeps an edit on first dismissal and drops it only after a second dismissal', async t => {
  const calls: CommandCall[] = []
  t.mock.method(HostConnection.prototype, 'command', async (name: Parameters<HostConnection['command']>[0], args: Parameters<HostConnection['command']>[1]) => {
    calls.push([name, args])
    if (name === 'directions.read') return baseline
    if (name === 'directions.save') return { saved: true, file: baseline }
    throw Error(`Unexpected command: ${name}`)
  })
  openHostFixture()
  const conversationDraftBefore = useChat.getState().draft.text
  const view = await mountView(() => createElement('main', null, createElement(DirectionsSection)))
  const click = (label: string) => view.change(() => button(view.container, label).click())
  try {
    assert.equal(find(view.container, node => node.attributes['data-simulated-geometry'] === 'centered-modal')?.attributes['data-open'], 'false')
    await click('Edit directions')
    await view.change(() => {})
    assert.equal(field(view.container).value, baseline.text)
    assert.deepEqual(calls, [['directions.read', {}]])

    const draft = 'SYNTHETIC PRIVATE DRAFT — keep this only in the directions editor.'
    await view.change(() => enterText(field(view.container), draft))
    await click('Dismiss directions')
    await view.change(() => {})
    assert.equal(field(view.container).value, draft, 'the first close request keeps the field available to edit')
    assert.match(view.container.textContent, /Unsaved changes\. Close again to drop them\./)
    assert.equal(view.container.textContent.includes(draft), false, 'the draft is not rendered into any other page text')
    assert.equal(useChat.getState().draft.text, conversationDraftBefore, 'directions never write into the unrelated conversation draft')

    const revised = `${draft}\nStill only directions.`
    await view.change(() => enterText(field(view.container), revised))
    assert.equal(field(view.container).value, revised, 'the user can keep editing after the warning')
    assert.equal(useChat.getState().draft.text, conversationDraftBefore)

    await click('Dismiss directions')
    await view.change(() => {})
    assert.match(view.container.textContent, /Close again to drop them/)
    await click('Dismiss directions')
    await view.change(() => {})
    assert.equal(find(view.container, node => node.attributes['data-dialog-content'] === 'settings-directions'), undefined)
    assert.equal(calls.filter(([name]) => name === 'directions.save').length, 0, 'dismissal never saves the draft')

    await click('Edit directions')
    await view.change(() => {})
    assert.equal(field(view.container).value, baseline.text, 'reopening reads the unchanged synthetic baseline')
    assert.equal(calls.filter(([name]) => name === 'directions.read').length, 2)
    assert.equal(useChat.getState().draft.text, conversationDraftBefore)
  } finally {
    await view.unmount()
    hostStore.setState(initialHostState, true)
  }
})

test('mounted stale directions draft requires explicit reload and never appears in the conversation draft', async t => {
  const calls: CommandCall[] = []
  let reads = 0
  t.mock.method(HostConnection.prototype, 'command', async (name: Parameters<HostConnection['command']>[0], args: Parameters<HostConnection['command']>[1]) => {
    calls.push([name, args])
    if (name === 'directions.read') return ++reads === 1 ? baseline : changedOnDisk
    if (name === 'directions.save') return { saved: false, message: 'changed since open' }
    throw Error(`Unexpected command: ${name}`)
  })
  openHostFixture()
  const conversationDraftBefore = useChat.getState().draft.text
  const view = await mountView(() => createElement('main', null, createElement(DirectionsSection)))
  const click = (label: string) => view.change(() => button(view.container, label).click())
  try {
    await click('Edit directions')
    await view.change(() => {})
    const draft = 'SYNTHETIC PRIVATE STALE DRAFT — not a conversation message.'
    await view.change(() => enterText(field(view.container), draft))
    await click('Save⌘S')
    await view.change(() => {})

    assert.deepEqual(calls, [
      ['directions.read', {}],
      ['directions.save', { text: draft, version: baseline.version }],
    ])
    assert.match(view.container.textContent, /AGENTS\.md changed since it was opened\. Nothing was saved\./)
    assert.ok(button(view.container, 'Reload'), 'the conflict offers an explicit reload action')
    assert.equal(field(view.container).value, draft, 'the conflict does not silently replace the stale draft')
    assert.equal(find(view.container, node => node.tagName === 'BUTTON' && node.textContent.startsWith('Save'))?.disabled, true)
    assert.equal(useChat.getState().draft.text, conversationDraftBefore)
    assert.equal(view.container.textContent.includes(draft), false, 'the draft remains field-only, not visible on another surface')

    await click('Reload')
    await view.change(() => {})
    assert.deepEqual(calls, [
      ['directions.read', {}],
      ['directions.save', { text: draft, version: baseline.version }],
      ['directions.read', {}],
    ], 'only the user-requested reload reads the newer file')
    assert.equal(field(view.container).value, changedOnDisk.text)
    assert.equal(view.container.textContent.includes(draft), false)
    assert.equal(useChat.getState().draft.text, conversationDraftBefore)
    assert.equal(find(view.container, node => node.tagName === 'BUTTON' && node.textContent.startsWith('Save'))?.disabled, true)
  } finally {
    await view.unmount()
    hostStore.setState(initialHostState, true)
  }
})

// Plain-node geometry and focus seam. The registration/control callbacks remain the real editor's.
function editorPage(container: Node): Document {
  const page=container.ownerDocument as Document
  const nodes=(node:Node):Node[]=>[node,...node.childNodes.flatMap(nodes)]
  const matches=(node:Node,selector:string)=>selector.split(',').some(raw=>{
    const part=raw.trim(), attr=part.match(/^\[([^=\]]+)(?:="([^"]+)")?\]$/)
    if (attr) return Object.hasOwn(node.attributes,attr[1]!) && (attr[2]===undefined || node.attributes[attr[1]!]===attr[2])
    return part===':disabled' ? node.disabled : false
  })
  const decorate=()=>{
    for (const node of nodes(container)) Object.assign(node,{
      matches:(selector:string)=>matches(node,selector),
      querySelectorAll:(selector:string)=>selector.includes(' > ')?nodes(node).filter(n=>matches(n,'[data-settings-root]')):nodes(node).slice(1).filter(n=>matches(n,selector)),
      getClientRects:()=>[{}], focus:()=>Object.defineProperty(page,'activeElement',{configurable:true,value:node}),
    })
  }
  Object.assign(page,{hasFocus:()=>true,hidden:false,querySelector:(selector:string)=>{decorate(); return nodes(container).find(n=>matches(n,selector))},querySelectorAll:(selector:string)=>{decorate();return nodes(container).filter(n=>matches(n,selector))}})
  return page
}

test('private editor navigation uses exact mounted revision, warns/stays and hands destructive controls to the human', async t=>{
  const calls: string[]=[]
  t.mock.method(HostConnection.prototype,'command',async (name: string)=>{
    calls.push(name)
    if(name==='directions.read') return calls.length===1?baseline:changedOnDisk
    if(name==='directions.save') return {saved:false,message:'conflict fixture'}
    throw Error('Unexpected command')
  })
  openHostFixture()
  const view=await mountView(()=>createElement('main',{'data-active-canvas-screen':'settings'},createElement('div',{'data-settings-root':''},createElement(DirectionsSection))))
  const page=editorPage(view.container), {applyDirectionsEditor}=await import('../src/features/settings/directions-editor-window.ts')
  const home=await realpath(await mkdtemp(join(tmpdir(),'directions-editor-cli-')))
  const openSelectedHome=()=>{openHostFixture(); hostStore.setState({home})}
  openSelectedHome()
  await mkdir(join(home,'client')); await writeFile(join(home,'client','host.json'),JSON.stringify({port:12345,token:'synthetic-token'}))
  const mountedPanel=()=>find(view.container,node=>node.attributes['data-dialog-content']==='settings-directions')
  const observe=(): UiDriveObservation=>({screen:'settings',routeKey:'settings',visible:true,owner:view.container,focus:null,selection:null,controls:[],overlay:mountedPanel()?'dialog':null,overlayStack:mountedPanel()?['dialog']:[]})
  const drive=createUiDrive({observe,currentScreen:()=> 'settings',currentRoute:()=> 'settings',navigate:()=>{throw Error('Unexpected navigation')},subscribeView:()=>()=>{},wait:async()=>{},ownPresentationOverlay:owner=>owner==='directions-editor' && !!mountedPanel(),applyPresentation:async (action,signal)=>{assert.equal(action.kind,'directions-editor');if(action.kind!=='directions-editor')throw Error('Unexpected action'); return applyDirectionsEditor(action,signal,page)}})
  const dispatch=async (words:string[])=>{
    const request=parseUiDrive('directions-editor',[...words,'--json'])
    assert.deepEqual(request,{action:parseDirectionsEditorArgs(words),json:true})
    let output=''
    await view.change(async ()=>{output=await runUiDrive(home,request,async (_url,init)=>{
      assert.ok(init && typeof init.body==='string')
      assert.equal(new Headers(init.headers).get('X-Hobkin-Home'),encodeURIComponent(home))
      const body=JSON.parse(init.body); const result=await drive.run(body.action)
      return Response.json({...result,home,windowId:'synthetic-window'})
    })})
    const receipt=JSON.parse(output).view.presentation as DirectionsEditorReceipt
    assert.equal(isDirectionsEditorReceipt(receipt),true); assert.ok(!output.includes('SYNTHETIC PRIVATE')); assert.ok(!output.includes(baseline.path)); assert.ok(!output.includes('synthetic-token'))
    return receipt
  }
  const status=async ()=>{const r=await dispatch(['status']); assert.equal(r.status,'applied'); assert.ok('result' in r && 'revision' in r.result); return r.result as {revision:string;controls:string[]}}
  const click=(label:string)=>view.change(()=>button(view.container,label).click())
  try {
    assert.equal((await dispatch(['status'])).status,'unavailable')
    await click('Edit directions'); await view.change(()=>{})
    const clean=await status(); assert.deepEqual(clean.controls,['close'])
    await view.change(()=>enterText(field(view.container),'SYNTHETIC PRIVATE DRAFT'))
    assert.equal((await dispatch(['close','--revision',clean.revision])).status,'stale')
    const dirty=await status(); assert.deepEqual(dirty.controls,['close','revert'])
    const duplicate=Object.assign((page as Document).createElement('div') as unknown as Node,{attributes:{'data-directions-editor-tile':''}})
    const root=find(view.container,n=>Object.hasOwn(n.attributes,'data-settings-root'))!
    root.appendChild(duplicate); assert.equal((await dispatch(['status'])).status,'unavailable'); root.removeChild(duplicate)
    const duplicatePanel=Object.assign((page as Document).createElement('div') as unknown as Node,{attributes:{'data-directions-editor-panel':''}})
    root.appendChild(duplicatePanel); assert.equal((await dispatch(['status'])).status,'unavailable'); root.removeChild(duplicatePanel)
    assert.deepEqual(await dispatch(['close','--revision',dirty.revision]),{kind:'directions-editor',op:'close',revision:dirty.revision,status:'applied',result:{effect:'warned'}})
    const warning=await status(); assert.deepEqual(warning.controls,['discard','revert','stay'])
    assert.deepEqual(await dispatch(['discard','--revision',warning.revision]),{kind:'directions-editor',op:'discard',revision:warning.revision,status:'pending',result:{handoff:true}})
    assert.equal(field(view.container).value,'SYNTHETIC PRIVATE DRAFT', 'discard requires human click; stay cancels the warning')
    assert.deepEqual(await dispatch(['stay','--revision',warning.revision]),{kind:'directions-editor',op:'stay',revision:warning.revision,status:'applied',result:{effect:'stayed'}})
    const stay=await status(); assert.equal((await dispatch(['discard','--revision',stay.revision])).status,'pending')
    const handoff=(op:string,id:string)=>({kind:'directions-editor',op,revision:id,status:'pending',result:{handoff:true}})
    assert.deepEqual(await dispatch(['revert','--revision',stay.revision]),handoff('revert',stay.revision))
    assert.equal(field(view.container).value,'SYNTHETIC PRIVATE DRAFT')
    await click('Revert'); assert.equal(field(view.container).value,baseline.text)
    await view.change(()=>enterText(field(view.container),'SYNTHETIC PRIVATE conflict'))
    await click('Save⌘S'); await view.change(()=>{}) // local synthetic conflict, never a CLI save
    const conflict=await status(); assert.ok(conflict.controls.includes('reload'))
    assert.deepEqual(await dispatch(['reload','--revision',conflict.revision]),handoff('reload',conflict.revision))
    assert.equal(field(view.container).value,'SYNTHETIC PRIVATE conflict')
    await click('Reload'); await view.change(()=>{}); assert.equal(field(view.container).value,changedOnDisk.text)
    const reloaded=await status()
    assert.equal((await dispatch(['reload','--revision',conflict.revision])).status,'stale')
    hostStore.setState({home:'/foreign-fixture',epoch:42}); assert.equal((await dispatch(['close','--revision',reloaded.revision])).status,'unavailable'); openSelectedHome()
    // New instance cannot borrow the old editor's receipt.
    await click('Dismiss directions'); await click('Edit directions'); await view.change(()=>{})
    assert.equal((await dispatch(['close','--revision',reloaded.revision])).status,'stale')
    const latest=await status(); const cancelled=new AbortController();cancelled.abort();assert.equal((await applyDirectionsEditor(parseDirectionsEditorArgs(['close','--revision',latest.revision]),cancelled.signal,page)).status,'unavailable')
    await view.change(()=>enterText(field(view.container),'SYNTHETIC PRIVATE discard'))
    const toClose=await status(); assert.equal((await dispatch(['close','--revision',toClose.revision])).status,'applied')
    const toDiscard=await status(); assert.deepEqual(await dispatch(['discard','--revision',toDiscard.revision]),handoff('discard',toDiscard.revision))
    assert.equal(field(view.container).value,'SYNTHETIC PRIVATE discard')
    await click('Dismiss directions'); assert.equal(mountedPanel(),undefined)
    assert.equal((await dispatch(['status'])).status,'unavailable')
    assert.throws(()=>parseUiDrive('directions-editor',['revert']))
    assert.throws(()=>parseUiDrive('directions-editor',['status','--revision',toDiscard.revision]))
    assert.equal(isDirectionsEditorReceipt({kind:'directions-editor',op:'status',status:'applied',result:{...toDiscard,text:'SYNTHETIC PRIVATE'}}),false)
    assert.deepEqual(calls,['directions.read','directions.save','directions.read','directions.read'])
  } finally { drive.dispose(); await view.unmount(); hostStore.setState(initialHostState,true); await rm(home,{recursive:true,force:true}) }
})

import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createStore } from 'zustand/vanilla'
import { createContext, createElement, useContext, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { DEV_UI_ORIGIN } from '../../host/src/access.ts'
import { afterTest, hostFor, temporaryDirectory } from '../../host/test/support.ts'
import { HostConnection, type SocketLike } from '../src/lib/host/connection.ts'
import { applyHostMessage, applyLink, initialHostState, isLive } from '../src/lib/host/state.ts'
import { mountView, readViews } from './view-draws.ts'

const ModalRequest = createContext<((open: boolean) => void) | null>(null)

// The plain-node renderer has no browser portal or paint. This shell keeps the real editor and close callback mounted,
// and labels its centered-modal geometry as simulated rather than claiming native popup rendering.
function Dialog({ open, onOpenChange, children }: { open: boolean; onOpenChange: (open: boolean) => void; children: ReactNode }) {
  return createElement(ModalRequest.Provider, { value: onOpenChange },
    createElement('div', { 'data-simulated-geometry': 'centered-modal', 'data-open': String(open) }, open ? children : null))
}
function DialogContent({ children, ...attrs }: { children: ReactNode; 'data-directions-editor-panel'?: string }) {
  const request = useContext(ModalRequest)
  return createElement('div', { 'data-dialog-content': 'settings-directions', 'data-directions-editor-panel': attrs['data-directions-editor-panel'], role: 'dialog', 'data-ui-drive-overlay':'dialog', 'data-open':'' }, children,
    createElement('button', { type: 'button', 'aria-label': 'Dismiss directions', 'data-slot': 'dialog-close', onClick: () => request?.(false) }, 'Dismiss'))
}
const DialogHeader = ({ children }: { children: ReactNode }) => createElement('header', null, children)
const DialogTitle = ({ children }: { children: ReactNode }) => createElement('h2', null, children)
const DialogDescription = ({ children }: { children: ReactNode }) => createElement('p', null, children)
const Button = ({ children, ...props }: ButtonHTMLAttributes<HTMLButtonElement>) => createElement('button', props, children)
const Kbd = ({ children }: { children: ReactNode }) => createElement('kbd', null, children)



type Node = Awaited<ReturnType<typeof mountView>>['container']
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

// The only simulated effects are geometry, dialog portal/dismiss binding and DOM focus.
// The central adapter consumes the real mounted editor's registration and commits.
function editorPage(container:Node):Document {
  const page=container.ownerDocument as Document
  const nodes=(node:Node):Node[]=>[node,...node.childNodes.flatMap(nodes)]
  const matches=(node:Node,selector:string):boolean=>selector.split(',').some(raw=>{
    const part=raw.trim(), attrs=[...part.matchAll(/\[([^=\]]+)(?:="([^"]+)")?\]/g)]
    if(attrs.length)return attrs.every(([,key,value])=>Object.hasOwn(node.attributes,key!)&&(value===undefined||node.attributes[key!]===value))
    return part===':disabled'?node.disabled:node.tagName===part.toUpperCase()
  })
  const rect={left:0,right:20,top:0,bottom:20,width:20,height:20};let hit:Node
  const decorate=()=>{for(const node of nodes(container))Object.assign(node,{
    matches:(selector:string)=>matches(node,selector),
    getAttribute:(key:string)=>node.attributes[key]??null,hasAttribute:(key:string)=>Object.hasOwn(node.attributes,key),
    querySelectorAll:(selector:string)=>selector.includes(' > ')?nodes(node).filter(n=>matches(n,'[data-settings-root]')):nodes(node).slice(1).filter(n=>matches(n,selector)),
    querySelector:(selector:string)=>nodes(node).slice(1).find(n=>matches(n,selector.replace(':scope > ','')))??null,
    getClientRects:()=>[rect],getBoundingClientRect:()=>{hit=node;return rect},focus:()=>Object.defineProperty(page,'activeElement',{configurable:true,value:node}),
  })}
  const win=Object.assign(new EventTarget(),{HTMLIFrameElement:class{},innerWidth:100,innerHeight:100,getComputedStyle:()=>({display:'block',visibility:'visible',opacity:'1',overflowX:'visible',overflowY:'visible',position:'static',zIndex:'auto'})})
  Object.assign(page,{defaultView:win,documentElement:container,body:container,hasFocus:()=>true,hidden:false,visibilityState:'visible',getElementById:()=>null,elementFromPoint:()=>hit,
    querySelector:(selector:string)=>{decorate();return nodes(container).find(n=>matches(n,selector))??null},querySelectorAll:(selector:string)=>{decorate();return nodes(container).filter(n=>matches(n,selector))}})
  return page
}

const cli=fileURLToPath(new URL('../../packages/hobkin/src/cli/main.mjs',import.meta.url))
const isolated='HOBKIN_DIRECTIONS_PUBLIC_ISOLATED'
test('public Directions editor uses its admitted socket and never delivers private text in drive receipts', {timeout:60_000}, async t=>{
  if(process.env[isolated]!=='1'){
    const result=await new Promise<{error:Error|null;out:string;err:string}>(resolve=>execFile(process.execPath,['test',fileURLToPath(import.meta.url)],{timeout:50_000,env:{...process.env,[isolated]:'1'}},(error,out,err)=>resolve({error,out,err})))
    assert.equal(result.error,null,`${result.out}\n${result.err}`);return
  }
  readViews({
    'components/ui/button.tsx': { Button },
    'components/ui/dialog.tsx': { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle },
    'components/ui/kbd.tsx': { Kbd },
  })
  const temp=temporaryDirectory(t),home=join(temp,'home')
  for (const [key,value] of Object.entries({HOME:temp,HOBKIN_HOME:home})) {
    const old=process.env[key];process.env[key]=value
    afterTest(t,()=>{if(old===undefined)delete process.env[key];else process.env[key]=old})
  }
  const host=await hostFor(t,{root:home,keychain:false,integrationFolder:[],scripted:{reply:()=>({text:'Fixture only'})}})
  const path=join(home,'AGENTS.md'), baseline='PRIVATE BASELINE FIXTURE\n', draft='PRIVATE UNSAVED FIXTURE\n'
  writeFileSync(path,baseline,{mode:0o600})
  const store=createStore(()=>initialHostState),sent:string[]=[], received:string[]=[]
  let page:Document
  let readReply!:()=>void
  const readObserved=new Promise<void>(resolve=>{readReply=resolve})
  const connection=new HostConnection({discover:async()=>({url:host.url,token:host.token}),createSocket:url=>{
    assert.match(url,/&ui=1$/)
    const socket=new WebSocket(url,{headers:{origin:DEV_UI_ORIGIN}} as unknown as string[])
    const send=socket.send.bind(socket);socket.send=(data)=>{sent.push(String(data));return send(data)}
    socket.addEventListener('message',event=>{received.push(String(event.data));if (JSON.parse(String(event.data)).type==='result' && String(event.data).includes(baseline.trim())) queueMicrotask(readReply)})
    return socket as unknown as SocketLike
  },onMessage:message=>store.setState(applyHostMessage(store.getState(),message),true),onLink:link=>store.setState(applyLink(store.getState(),link),true),createUiDrive:async()=>(await import('../src/app/ui-drive-window.ts')).createMountedUiDrive(page)})
  for(const [key,value] of Object.entries({__hobkinHost:{store,connection,holds:0},location:{search:''},MutationObserver:class{observe(){} disconnect(){}}})){
    const old=Object.getOwnPropertyDescriptor(globalThis,key);Object.defineProperty(globalThis,key,{configurable:true,value});afterTest(t,()=>{if(old)Object.defineProperty(globalThis,key,old);else Reflect.deleteProperty(globalThis,key)})
  }
  const {hostStore}=await import('../src/lib/host/client.ts');assert.equal(hostStore,store)
  const {useView}=await import('../src/app/view-store.ts'),{useSetup}=await import('../src/features/onboarding/store.ts'),{useTour}=await import('../src/features/tour/store.ts'),{useVoice}=await import('../src/features/voice/store.ts')
  await import('../src/app/ui-drive-window.ts')
  const {DirectionsSection}=await import('../src/features/settings/DirectionsTile.tsx')
  useView.setState({screen:'settings',spotlight:false,veil:null,trail:[]});useSetup.setState({open:false});useTour.setState({open:false});useVoice.setState({open:false})
  const view=await mountView(()=>createElement('main',{'data-active-canvas-screen':'settings'},createElement('section',{'data-canvas-screen':'settings'},createElement('div',{'data-ui-drive-content':'settings'},createElement('div',{'data-settings-root':''},createElement(DirectionsSection))))),true)
  page=editorPage(view.container)
  afterTest(t,()=>view.unmount());afterTest(t,()=>connection.stop())
  await view.change(async()=>await new Promise<void>((resolve,reject)=>{const timeout=setTimeout(()=>{stop();reject(Error('fixture socket never became live'))},5000);const stop=store.subscribe(state=>{if(isLive(state)&&state.snapshotReady&&state.snapshot.connection==='connected'){clearTimeout(timeout);stop();resolve()}});connection.start()}))
  const click=(label:string)=>view.change(()=>button(view.container,label).click())
  const run=async(...args:string[])=>{
    let answer!: {error:Error|null;out:string;err:string}
    await view.change(async()=>{answer=await new Promise(resolve=>execFile(process.execPath,[cli,'directions-editor',...args,'--home',home,'--json'],{cwd:temp,timeout:8000,env:{HOME:temp,HOBKIN_HOME:home,PATH:process.env.PATH??''}},(error,out,err)=>resolve({error,out,err})))})
    const transcripts=[answer.out,answer.err,...sent.filter(text=>JSON.parse(text).type==='ui-receipt'||JSON.parse(text).type==='ui-request'),...received.filter(text=>JSON.parse(text).type==='ui-receipt'||JSON.parse(text).type==='ui-request')]
    for(const text of transcripts)for(const privateValue of [baseline.trim(),draft.trim(),'AGENTS.md',host.token])assert.ok(!text.includes(privateValue),'private material escaped into drive wire or output')
    assert.equal(answer.error,null,`${args.join(' ')}: ${answer.err}`)
    return JSON.parse(answer.out).view.presentation
  }
  await view.change(async()=>{button(view.container,'Edit directions').click()})
  await view.change(async()=>{
    let timer:ReturnType<typeof setTimeout>|undefined
    try {await Promise.race([readObserved,new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(Error('directions read reply was not observed')),5000)})])}
    finally {clearTimeout(timer)}
  })
  assert.equal(field(view.container).value,baseline)
  const clean=await run('status');assert.equal(clean.status,'applied');assert.deepEqual(clean.result.controls,['close'])
  await view.change(()=>enterText(field(view.container),draft))
  assert.equal((await run('close','--revision',clean.result.revision)).status,'stale')
  const dirty=await run('status');assert.deepEqual(dirty.result.controls,['close','revert'])
  assert.equal((await run('close','--revision',dirty.result.revision)).result.effect,'warned')
  assert.match(view.container.textContent,/Unsaved changes/)
  const warning=await run('status');assert.deepEqual(warning.result.controls,['discard','revert','stay'])
  assert.notEqual(warning.result.revision,dirty.result.revision)
  assert.deepEqual(await run('discard','--revision',warning.result.revision),{kind:'directions-editor',op:'discard',revision:warning.result.revision,status:'pending',result:{handoff:true}})
  assert.equal((page.activeElement as unknown as Node).attributes['data-slot'],'dialog-close')
  assert.equal(field(view.container).value,draft)
  assert.equal((await run('stay','--revision',warning.result.revision)).result.effect,'stayed')
  assert.doesNotMatch(view.container.textContent,/Unsaved changes/)
  const stayed=await run('status');assert.deepEqual(stayed.result.controls,['close','revert'])
  assert.deepEqual(await run('revert','--revision',stayed.result.revision),{kind:'directions-editor',op:'revert',revision:stayed.result.revision,status:'pending',result:{handoff:true}})
  assert.equal(field(view.container).value,draft)
  assert.equal((page.activeElement as unknown as Node).textContent,'Revert')
  await click('Revert');assert.equal(field(view.container).value,baseline)
  const reverted=await run('status');store.setState({epoch:store.getState().epoch+1})
  assert.equal((await run('close','--revision',reverted.result.revision)).status,'unavailable')
  assert.equal(readFileSync(path,'utf8'),baseline)
  const commands=sent.map(text=>JSON.parse(text)).filter(frame=>frame.type==='command'&&frame.name.startsWith('directions.'))
  assert.deepEqual(commands.map(frame=>frame.name),['directions.read'])
  const requests=received.map(text=>JSON.parse(text)).filter(frame=>frame.type==='ui-request')
  const receipts=sent.map(text=>JSON.parse(text)).filter(frame=>frame.type==='ui-receipt')
  assert.ok(requests.length>0,'actual drive requests cross the socket')
  assert.deepEqual(receipts.map(frame=>frame.id),requests.map(frame=>frame.id),'each drive request receives its own serialized socket receipt')
  assert.ok(requests.every(frame=>frame.action.kind==='directions-editor'))
})

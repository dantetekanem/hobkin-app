import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { isPetsAction, isPetsReceipt, matchesPetsReceipt, parsePetsArgs, PET_MOODS } from 'hobkin/src/cli/pets-settings-contract.mjs'
import { MOODS } from '../src/avatar/moods.tsx'
import { PET_LIMIT, type PetDesign } from '../src/avatar/custom-pet.ts'
import { mountedPage } from './mounted-page-fixture.ts'
import { after } from 'node:test'

// Zustand's persist middleware captures window.localStorage when each singleton is first imported. Keep this fixture's
// synthetic storage and singleton imports in a fresh Bun process so other joined UI tests cannot initialize them first.
if (process.env.HOBKIN_PET_SETTINGS_CHILD !== '1') {
  test('pet settings CLI and preview fixtures run with a fresh persistent-store singleton', { timeout: 60000 }, async () => {
    const child = spawn(process.execPath, ['test', '--timeout', '60000', fileURLToPath(import.meta.url)], {
      cwd: fileURLToPath(new URL('../..', import.meta.url)),
      env: { ...process.env, HOBKIN_PET_SETTINGS_CHILD: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const stdout: Buffer[] = [], stderr: Buffer[] = []
    child.stdout.on('data', chunk => stdout.push(chunk))
    child.stderr.on('data', chunk => stderr.push(chunk))
    const [status] = await once(child, 'close')
    assert.equal(status, 0, `isolated pet settings fixture failed:\n${Buffer.concat(stdout)}\n${Buffer.concat(stderr)}`)
  })
} else {
  const storage = {getItem:()=>null,setItem:()=>{},removeItem:()=>{}}
  const oldWindow=Object.getOwnPropertyDescriptor(globalThis,'window'), oldStorage=Object.getOwnPropertyDescriptor(globalThis,'localStorage')
  Object.defineProperty(globalThis,'window',{configurable:true,value:{localStorage:storage}})
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:storage})
  after(()=>{if(oldWindow)Object.defineProperty(globalThis,'window',oldWindow);else Reflect.deleteProperty(globalThis,'window');if(oldStorage)Object.defineProperty(globalThis,'localStorage',oldStorage);else Reflect.deleteProperty(globalThis,'localStorage')})
  const { useSettings } = await import('../src/features/settings/store.ts')
  const { useView } = await import('../src/app/view-store.ts')
  const { hostStore } = await import('../src/lib/host/client.ts')
  const { useChat } = await import('../src/features/chat/chat-store.ts')
  const { applyPetsSettings, registerPetControls } = await import('../src/features/settings/pets-settings-window.ts')

const fox:PetDesign = {id:'fox',name:'Fox',color:'#bb5555',eyes:'#ffeecc',body:'M35 185 Q30 70 100 70 Q168 70 165 185 Z',left:'M55 103 L42 38 L91 81 Z',right:'M145 103 L158 38 L109 81 Z'}

test('pets grammar limits inputs and attests only observed state or explicit native handoff',()=>{
  assert.deepEqual(PET_MOODS,MOODS)
  const version='a'.repeat(64)
  assert.deepEqual(parsePetsArgs(['preview','custom:fox','sad','--version',version]),{kind:'pets-preview',ref:'custom:fox',mood:'sad',version})
  for(const args of [['remove','round','--version',version],['use','custom:x'],['preview','none','bad','--version',version],['request','x'.repeat(801)]]) assert.throws(()=>parsePetsArgs(args))
  assert.equal(isPetsAction({kind:'pets-list',extra:true}),false)
  const a=parsePetsArgs(['request','wild fox'])
  assert.equal(isPetsReceipt({...a,status:'applied'}),false)
  assert.equal(matchesPetsReceipt(a,{...a,status:'pending',result:{handoff:true}}),true)
  assert.equal(matchesPetsReceipt(a,{...a,text:'different',status:'pending',result:{handoff:true}}),false)
  const preview=parsePetsArgs(['preview','custom:fox','happy','--version',version])
  assert.equal(matchesPetsReceipt(preview,{...preview,status:'applied',result:{previewOnly:true}}),true)
  assert.equal(isPetsReceipt({...preview,status:'pending',result:{handoff:true}}),false)
})

test('mounted pets roundtrip observes list/use/remove and leaves preview/request to user',async t=>{
  const page=mountedPage(), previous=useSettings.getState(), host=hostStore.getState(), view=useView.getState(), chat=useChat.getState()
  t.after(()=>{useSettings.setState(previous,true);hostStore.setState(host,true);useView.setState(view,true);useChat.setState(chat,true)})
  const globals={document:page.document,MutationObserver:page.Observer,requestAnimationFrame:(fn:()=>void)=>setTimeout(fn,0),cancelAnimationFrame:clearTimeout}
  for(const [key,value] of Object.entries(globals)) {
    const prior=Object.getOwnPropertyDescriptor(globalThis,key)
    Object.defineProperty(globalThis,key,{configurable:true,value})
    t.after(()=>{if(prior)Object.defineProperty(globalThis,key,prior);else Reflect.deleteProperty(globalThis,key)})
  }
  page.mount('settings')
  const query=page.document.querySelector.bind(page.document)
  Object.defineProperty(page.document,'querySelector',{configurable:true,value:(s:string)=>s==='[data-active-canvas-screen="settings"]'?query('[data-active-canvas-screen]'):query(s)})
  const main=query('[data-active-canvas-screen]') as unknown as ReturnType<typeof page.element>
  const root=Object.assign(page.element({settingsRoot:''}),{scrollTop:0}), section=page.element(), tile=page.element()
  section.attrs.set('aria-label','Pet');section.parentElement=root;tile.parentElement=section
  root.querySelectorAll=s=>s==='section[aria-label]'?[section]:[]
  main.querySelectorAll=s=>s==='[data-canvas-screen="settings"] > [data-ui-drive-content="settings"] > [data-settings-root]'?[root]:[]
  const received:unknown[]=[]
  const unregister=registerPetControls(tile as unknown as HTMLElement,a=>{received.push(a);return true})
  t.after(unregister)
  hostStore.setState({home:'/isolated',link:'open'})
  useView.setState({screen:'settings',spotlight:false,veil:null})
  useSettings.setState({pet:'ears',customPets:[]})
  useChat.getState().change({type:'typed',text:'unfinished synthetic draft'})
  const draft=useChat.getState().draft
  assert.equal(useSettings.getState().wearPet(fox),true)
  const run=(...args:string[])=>applyPetsSettings(parsePetsArgs(args),new AbortController().signal)
  const list=await run('list')
  assert.equal(list.status,'applied')
  if(list.status!=='applied'||list.kind!=='pets-list') throw Error('list was not observed')
  assert.equal(isPetsReceipt(list),true)
  assert.equal(list.result.limit,PET_LIMIT)
  assert.equal(list.result.current,'custom:fox')
  const saved=list.result.choices.find(c=>c.ref==='custom:fox')!, none=list.result.choices.find(c=>c.ref==='none')!
  assert.equal(saved.source,'saved');assert.equal(none.source,'none')
  assert.equal((await run('preview','custom:fox','happy','--version',saved.version)).status,'pending')
  assert.equal((await run('request','a synthetic fox')).status,'pending')
  assert.equal(received.length,2)
  assert.equal(useSettings.getState().pet,'custom:fox')
  assert.equal(useChat.getState().draft,draft)
  // Replace the accepting stub with a React-mounted PetTile. Geometry and settings
  // section traversal are the same synthetic page; the preview state/commit is real.
  unregister()
  const abort=new AbortController()
  const stopAbort=registerPetControls(tile as unknown as HTMLElement,()=>{abort.abort();return true})
  assert.equal((await applyPetsSettings(parsePetsArgs(['preview','custom:fox','sad','--version',saved.version]),abort.signal)).status,'unavailable')
  stopAbort()
  const stopStale=registerPetControls(tile as unknown as HTMLElement,()=>{useSettings.getState().wearPet({...fox,color:'#cc5566'});return true})
  assert.equal((await run('preview','custom:fox','sad','--version',saved.version)).status,'stale')
  stopStale();useSettings.getState().wearPet(fox)
  const {createElement,act}=await import('react')
  const {mountView,readViews,stillMotion}=await import('./view-draws.ts')
  readViews({'motion/react':{motion:stillMotion},'features/settings/SettingsScreen.tsx':{Tile:({children}:{children:import('react').ReactNode})=>createElement('section',null,children)},'components/ui/button.tsx':{Button:({children,...props}:import('react').ComponentProps<'button'>)=>createElement('button',props,children)}})
  const {PetTile}=await import('../src/features/settings/PetTile.tsx')
  const react=await mountView(()=>createElement(PetTile))
  try {
    const bridge=react.container.firstChild!.firstChild!
    type Node=typeof bridge
    const walk=(node:Node):Node[]=>[node,...node.childNodes.flatMap(walk)]
    const matching=(selector:string)=>walk(bridge).filter(node=>node.matches(selector)).map(node=>Object.assign(node,{getClientRects:()=>[{}]}))
    Object.assign(bridge,{getClientRects:()=>[{}],querySelectorAll:matching})
    const contains=section.contains;section.contains=node=>node===bridge||contains(node)
    let pending!:ReturnType<typeof run>
    await act(async()=>{pending=run('preview','custom:fox','sad','--version',saved.version);await new Promise(resolve=>setTimeout(resolve,40))})
    assert.deepEqual(await pending,{kind:'pets-preview',ref:'custom:fox',mood:'sad',version:saved.version,status:'applied',result:{previewOnly:true}})
    const preview=matching('[data-pet-mood-preview]')[0]!
    assert.match(preview.textContent,/Fox · sad · preview only/)
    assert.ok(walk(preview).some(node=>node.attributes['data-mood']==='sad'))
    assert.equal(useSettings.getState().customPets[0]?.body,fox.body)
    assert.equal(useSettings.getState().pet,'custom:fox')
    assert.equal(useChat.getState().draft,draft)
    section.contains=contains
  } finally {await react.unmount()}
  t.after(registerPetControls(tile as unknown as HTMLElement,()=>true))
  assert.deepEqual(await run('use','none','--version',none.version),{kind:'pets-use',ref:'none',version:none.version,status:'applied',result:{current:'none'}})
  assert.equal(useSettings.getState().wearPet({...fox,name:'Revised Fox'}),true)
  assert.equal((await run('remove','custom:fox','--version',saved.version)).status,'stale')
  const revised=await run('list')
  if(revised.status!=='applied'||revised.kind!=='pets-list') throw Error('revision not observed')
  const ref=revised.result.choices.find(c=>c.ref==='custom:fox')!
  assert.deepEqual(await run('remove','custom:fox','--version',ref.version),{kind:'pets-remove',ref:'custom:fox',version:ref.version,status:'applied',result:{current:'none'}})
  assert.equal((await run('use','custom:fox','--version',ref.version)).status,'stale')
  for(let i=0;i<PET_LIMIT;i++) assert.equal(useSettings.getState().wearPet({...fox,id:`p${i}`}),true)
  assert.equal(useSettings.getState().wearPet(fox),false)
  assert.equal(useChat.getState().draft,draft)
})

test('native proposal only changes the saved drawing on an explicit Use or Replace and use click',async()=>{
  const { createElement,useState } = await import('react')
  const { mountView } = await import('./view-draws.ts')
  const {petOffers}=await import('../src/avatar/pet-offer.ts')
  const { PetPreview } = await import('../src/avatar/PetPreview.tsx')
  const old=useSettings.getState()
  useSettings.setState({pet:'none',customPets:[]})
  let changeProposal:(text:string)=>void=()=>{}
  function Proposal() {const [text,setText]=useState(JSON.stringify(fox));changeProposal=setText;return createElement(PetPreview,{text})}
  const view=await mountView(()=>createElement(Proposal))
  type Node=typeof view.container
  const walk=(node:Node):Node[]=>[node,...node.childNodes.flatMap(walk)]
  const offer=()=>walk(view.container).find(n=>n.tagName==='BUTTON'&&'data-chat-inline-offer'in n.attributes)!
  try {
    assert.equal(offer().textContent,'Use Fox')
    const first=petOffers.get(offer() as unknown as Element)!
    assert.equal(first.kind,'pet-use');assert.equal(first.current(),true)
    const node=offer()
    await view.change(()=>changeProposal(JSON.stringify({...fox,color:'#aabbcc'})))
    assert.equal(offer(),node);assert.notEqual(petOffers.get(node as unknown as Element),first)
    await view.change(()=>changeProposal(JSON.stringify(fox)))
    await view.change(()=>{useSettings.setState({customPets:[{...fox,name:'Other Fox'}]})})
    assert.equal(offer(),node);assert.equal(first.current(),false)
    const replaced=petOffers.get(node as unknown as Element)!;assert.equal(replaced.kind,'pet-replace');assert.notEqual(replaced,first)
    await view.change(()=>useSettings.setState({customPets:[]}))
    assert.equal(useSettings.getState().pet,'none')
    await view.change(()=>offer().click())
    assert.equal(useSettings.getState().pet,'custom:fox')
    assert.equal(offer().textContent,'In use')
    assert.equal(petOffers.has(offer() as unknown as Element),false)
    await view.change(()=>useSettings.getState().wearPet({...fox,name:'Revised Fox'}))
    assert.equal(offer().textContent,'Replace Revised Fox and use')
    assert.equal(useSettings.getState().customPets[0]?.name,'Revised Fox')
    await view.change(()=>offer().click())
    assert.equal(useSettings.getState().customPets[0]?.name,'Fox')
    assert.equal(offer().textContent,'In use')
  } finally {await view.unmount();useSettings.setState(old,true)}
  })
}

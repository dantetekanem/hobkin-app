import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { isThemesAction, isThemesReceipt, matchesThemesReceipt, parseThemesArgs } from 'hobkin/src/cli/themes-settings-contract.mjs'
import { mountedPage } from './mounted-page-fixture.ts'
import { DARK_PALETTE, LIGHT_PALETTE } from '../src/features/settings/rules.ts'
import { themeCardRevision, themeSwatches } from '../src/features/settings/kept-themes.ts'
import { createHash } from 'node:crypto'
import { STALE_THEME_SNAPSHOT, themeSnapshotText, type KeptTheme } from '#shared/protocol/theme-history.ts'
import type { runCommand } from '../src/lib/host/client.ts'

const storage={getItem:()=>null,setItem:()=>{},removeItem:()=>{}}
const replace=(key:string,value:unknown,cleanup:(fn:()=>void)=>void)=>{
  const prior=Object.getOwnPropertyDescriptor(globalThis,key)
  Object.defineProperty(globalThis,key,{configurable:true,value})
  cleanup(()=>{if(prior) Object.defineProperty(globalThis,key,prior);else Reflect.deleteProperty(globalThis,key)})
}
replace('window',{localStorage:storage},after);replace('localStorage',storage,after)
const {useSettings}=await import('../src/features/settings/store.ts')
const {baseTheme}=await import('../src/app/base-theme.ts')
const {useView}=await import('../src/app/view-store.ts')
const {hostStore}=await import('../src/lib/host/client.ts')
const {useChat}=await import('../src/features/chat/chat-store.ts')
const {applyThemesSettings,registerThemeRequest}=await import('../src/features/settings/themes-settings-window.ts')
const a:KeptTheme={id:'00000001',name:'Moon',asked:null,palette:DARK_PALETTE,at:'2026-07-01T00:00:00Z'}
const b:KeptTheme={id:'00000002',name:'Sun',asked:null,palette:LIGHT_PALETTE,at:'2026-07-02T00:00:00Z'}

test('closed theme grammar cannot claim request or preview applied, or attest a different target',()=>{
  const v='a'.repeat(64)
  for(const args of [['preview','../css','--version',v],['use',a.id],['rename',a.id,'bad\nname','--version',v],['base','custom','--version',v],['restore','--version',v],['request','x'.repeat(801)]]) assert.throws(()=>parseThemesArgs(args))
  assert.equal(isThemesAction({kind:'themes-list',path:'/tmp/style.css'}),false)
  const preview=parseThemesArgs(['preview',a.id,'--version',v])
  assert.equal(isThemesReceipt({...preview,status:'applied'}),false)
  assert.equal(matchesThemesReceipt(preview,{...preview,status:'pending',result:{handoff:true}}),true)
  const restore=parseThemesArgs(['restore',a.id,'--version',v])
  assert.equal(matchesThemesReceipt(restore,{...restore,status:'applied',result:{current:'custom',id:b.id}}),false)
})

test('native theme handoff preserves drafts, never applies preview, guards versions and requires explicit save or fallback',async t=>{
  const page=mountedPage(), previous=useSettings.getState(), host=hostStore.getState(), view=useView.getState(), chat=useChat.getState(), base=baseTheme.getState()
  t.after(()=>{useSettings.setState(previous,true);hostStore.setState(host,true);useView.setState(view,true);useChat.setState(chat,true);baseTheme.setState(base,true)})
  for(const [key,value] of Object.entries({document:page.document,MutationObserver:page.Observer,requestAnimationFrame:(fn:()=>void)=>setTimeout(fn,0),cancelAnimationFrame:clearTimeout})) replace(key,value,fn=>t.after(fn))
  page.mount('settings')
  const query=page.document.querySelector.bind(page.document)
  Object.defineProperty(page.document,'querySelector',{configurable:true,value:(s:string)=>s==='[data-active-canvas-screen="settings"]'?query('[data-active-canvas-screen]'):query(s)})
  const main=query('[data-active-canvas-screen]') as unknown as ReturnType<typeof page.element>
  const root=Object.assign(page.element({settingsRoot:''}),{scrollTop:0}),section=page.element()
  const cards=[a,b].map(theme=>Object.assign(page.element({keptTheme:theme.id}),{scrollIntoView:()=>{}}))
  const input=Object.assign(page.element(),{value:''})
  const controls=['light','dark','system','custom'].map(value=>page.element({value}))
  let staleRender=false
  section.attrs.set('aria-label','Day and night');section.parentElement=root;[...cards,...controls].forEach(c=>c.parentElement=section);input.parentElement=section
  section.querySelectorAll=s=>{
    if(s==='[role="radiogroup"][aria-label="Theme"] > button[role="radio"][data-value]') return controls
    if(s!=='[data-kept-theme]'||!useSettings.getState().customTheme) return []
    if(!staleRender) for(const swatch of themeSwatches(hostStore.getState().themes,true)) {
      cards.find(c=>c.dataset.keptTheme===swatch.id)!.dataset.keptThemeRevision=themeCardRevision(swatch)
    }
    return cards
  }
  root.querySelectorAll=s=>s==='section[aria-label]'?[section]:[]
  main.querySelectorAll=s=>s==='[data-canvas-screen="settings"] > [data-ui-drive-content="settings"] > [data-settings-root]'?[root]:[]
  t.after(registerThemeRequest(input as unknown as HTMLInputElement,text=>{input.value=text;return true}))
  hostStore.setState({home:'/isolated',link:'open',themes:{themes:[a,b],showing:true,worn:a.id},appearance:{id:1,name:a.name,palette:a.palette}})
  useSettings.setState({customTheme:true,appearanceId:1})
  useView.setState({screen:'settings',spotlight:false,veil:null})
  useChat.getState().change({type:'typed',text:'draft in conversation'})
  const draft=useChat.getState().draft, calls:string[]=[]
  let replaceInTransit=false
  const fake=((name:string,args:{id?:string;name?:string;theme?:'dark'|'light'|'system';expected?:string})=>{
    calls.push(name)
    const kept=hostStore.getState().themes!
    assert.equal(args.expected,createHash('sha256').update(themeSnapshotText(kept,hostStore.getState().appearance)).digest('hex'))
    if(replaceInTransit) throw Error(STALE_THEME_SNAPSHOT)
    if(name==='appearance.pick') {
      const theme=kept.themes.find(k=>k.id===args.id)!
      const id=useSettings.getState().appearanceId+1
      hostStore.setState({themes:{...kept,showing:true,worn:theme.id},appearance:{id,name:theme.name,palette:theme.palette}})
      useSettings.setState({customTheme:true,appearanceId:id})
    } else if(name==='appearance.use') {
      const id=useSettings.getState().appearanceId+1
      hostStore.setState({themes:{...kept,showing:false},appearance:{id,name:null,palette:DARK_PALETTE,use:args.theme}})
      useSettings.setState({customTheme:false,appearanceId:id});baseTheme.setState(args.theme!,true)
    } else if(name==='appearance.rename') hostStore.setState({themes:{...kept,themes:kept.themes.map(k=>k.id===args.id?{...k,name:args.name!}:k)}})
    else if(name==='appearance.remove') hostStore.setState({themes:{...kept,themes:kept.themes.filter(k=>k.id!==args.id)}})
    return Promise.resolve({ok:true})
  }) as typeof runCommand
  const run=(...args:string[])=>applyThemesSettings(parseThemesArgs(args),new AbortController().signal,fake)
  const list=async()=>{const r=await run('list');assert.ok(isThemesReceipt(r));if(r.status!=='applied'||r.kind!=='themes-list') throw Error('list unavailable');return r.result}
  let l=await list();const sv=l.choices.find(c=>c.id===b.id)!
  assert.equal((await run('preview',b.id,'--version',sv.version)).status,'pending')
  assert.equal(hostStore.getState().themes!.worn,a.id);assert.equal(calls.length,0)
  input.value='already drafting';assert.equal((await run('request','new theme')).status,'pending');assert.equal(input.value,'already drafting')
  input.value='';const requested=await run('request','new theme');assert.ok('result'in requested);assert.equal(input.value,'new theme');assert.equal(calls.length,0);assert.equal(useChat.getState().draft,draft)
  assert.equal((await run('remove',a.id,'--version',l.choices[0]!.version)).status,'unavailable')
  staleRender=true
  assert.equal((await run('rename',b.id,'Sunbeam','--version',sv.version)).status,'applied')
  assert.equal((await run('use',b.id,'--version',sv.version)).status,'stale')
  l=await list();assert.equal(l.choices[1]!.visible,false)
  assert.equal((await run('preview',b.id,'--version',l.choices[1]!.version)).status,'unavailable')
  staleRender=false
  l=await list();assert.equal((await run('use',b.id,'--version',l.choices[1]!.version)).status,'applied')
  l=await list();assert.equal((await run('remove',a.id,'--version',l.choices[0]!.version)).status,'applied')
  l=await list();assert.equal((await run('base','system','--version',l.version)).status,'applied')
  l=await list();assert.equal(l.restore,b.id);assert.equal(l.choices[0]!.visible,false)
  assert.equal((await run('preview',b.id,'--version',l.choices[0]!.version)).status,'unavailable')
  assert.equal((await run('restore',b.id,'--version',l.version)).status,'applied')
  l=await list();replaceInTransit=true
  assert.equal((await run('rename',b.id,'Stale edit','--version',l.choices[0]!.version)).status,'stale')
  assert.equal(hostStore.getState().themes?.themes[0]?.name,'Sunbeam')
  assert.deepEqual(calls,['appearance.rename','appearance.pick','appearance.remove','appearance.use','appearance.pick','appearance.rename'])
})

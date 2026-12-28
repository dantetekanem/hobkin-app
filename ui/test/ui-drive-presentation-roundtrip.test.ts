import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { createStore } from 'zustand/vanilla'
import { fileURLToPath } from 'node:url'
import { DEV_UI_ORIGIN } from '../../host/src/access.ts'
import { afterTest, Client, hostFor, temporaryDirectory } from '../../host/test/support.ts'
import { HostConnection, type SocketLike, type WindowDrive } from '../src/lib/host/connection.ts'
import { applyHostMessage, applyLink, initialHostState, isLive, type HostState } from '../src/lib/host/state.ts'
import { themeCardRevision, themeSwatches } from '../src/features/settings/kept-themes.ts'
import { mountedPage } from './mounted-page-fixture.ts'
import type { PresentationView } from 'hobkin/src/cli/presentation-settings-contract.mjs'

const cli = fileURLToPath(new URL('../../packages/hobkin/src/cli/main.mjs',import.meta.url))
const isolatedProcess='HOBKIN_THEME_PUBLIC_CAS_ISOLATED'

test('presentation CLI traverses an authenticated host and mounted destination, retaining stale and unavailable receipts', {timeout:120000}, async t=>{
  if(process.env[isolatedProcess]!=='1') {
    const child=await new Promise<{code:number;out:string;err:string}>(resolve=>execFile(process.execPath,['test',fileURLToPath(import.meta.url)],{timeout:115000,env:{...process.env,[isolatedProcess]:'1'}},(error,out,err)=>resolve({code:error?1:0,out,err})))
    assert.equal(child.code,0,`${child.out}\n${child.err}`)
    return
  }
  const temp=temporaryDirectory(t), home=join(temp,'selected home')
  mkdirSync(home)
  const hostLog:string[]=[]
  const host=await hostFor(t,{root:home,integrationFolder:[],keychain:false,scripted:{reply:()=>({text:'Fixture'})},log:line=>hostLog.push(line)})
  const address=JSON.parse(readFileSync(join(home,'client','host.json'),'utf8'))
  const native=await Client.connect({port:host.port,token:address.token})
  afterTest(t,()=>native.close())
  const page=mountedPage()
  const storage={getItem:()=>null,setItem:()=>{},removeItem:()=>{}}
  const store=createStore<HostState>()(()=>initialHostState)
  let createMountedUiDrive:(page?:Document)=>WindowDrive
  let ready!:()=>void
  const live=new Promise<void>(resolve=>{ready=resolve})
  const update=()=>{const state=store.getState();if(isLive(state)&&state.snapshotReady&&state.snapshot.connection==='connected')ready()}
  const connection=new HostConnection({discover:async()=>({url:host.url,token:address.token}),createSocket:url=>new WebSocket(url,{headers:{origin:DEV_UI_ORIGIN}} as unknown as string[]) as unknown as SocketLike,onMessage:m=>{store.setState(state=>applyHostMessage(state,m),true);update()},onLink:link=>{store.setState(state=>applyLink(state,link),true);update()},createUiDrive:()=>createMountedUiDrive(page.document)})
  const globals={window:{localStorage:storage},localStorage:storage,location:{search:''},MutationObserver:page.Observer,requestAnimationFrame:(fn:()=>void)=>setTimeout(fn,0),cancelAnimationFrame:clearTimeout,__hobkinHost:{store,connection,holds:0}}
  for (const [name,value] of Object.entries(globals)) {
    const previous=Object.getOwnPropertyDescriptor(globalThis,name)
    Object.defineProperty(globalThis,name,{configurable:true,value})
    afterTest(t,()=>{if(previous)Object.defineProperty(globalThis,name,previous);else Reflect.deleteProperty(globalThis,name)})
  }
  const {useView}=await import('../src/app/view-store.ts')
  const {useSetup}=await import('../src/features/onboarding/store.ts')
  const {useTour}=await import('../src/features/tour/store.ts')
  const {useVoice}=await import('../src/features/voice/store.ts')
  const {useSettings,watchAppearance}=await import('../src/features/settings/store.ts')
  const {hostStore}=await import('../src/lib/host/client.ts')
  assert.equal(hostStore,store,'the production settings actions share the authenticated fixture connection')
  const {registerPetControls,paintedPetPreviews}=await import('../src/features/settings/pets-settings-window.ts')
  const {registerReading}=await import('../src/features/settings/readings-owner.ts')
  const {useNerdStats}=await import('../src/features/settings/nerd-stats-store.ts')
  const {createMountedUiDrive:makeMountedUiDrive}=await import('../src/app/ui-drive-window.ts')
  createMountedUiDrive=makeMountedUiDrive
  const previousDocument=Object.getOwnPropertyDescriptor(globalThis,'document')
  Object.defineProperty(globalThis,'document',{configurable:true,value:page.document})
  afterTest(t,()=>{if(previousDocument)Object.defineProperty(globalThis,'document',previousDocument);else Reflect.deleteProperty(globalThis,'document')})
  const prior=[useView.getState(),useSetup.getState(),useTour.getState(),useVoice.getState(),useSettings.getState(),hostStore.getState()] as const
  afterTest(t,()=>{ useView.setState(prior[0],true);useSetup.setState(prior[1],true);useTour.setState(prior[2],true);useVoice.setState(prior[3],true);useSettings.setState(prior[4],true);hostStore.setState(prior[5],true) })
  afterTest(t,watchAppearance(hostStore))
  const previousStats=useNerdStats.getState();afterTest(t,()=>useNerdStats.setState(previousStats,true));useNerdStats.getState().setOpen(false)
  useView.setState({screen:'home',spotlight:false,veil:null,trail:[]})
  useSetup.setState({open:false});useTour.setState({open:false});useVoice.setState({open:false});useSettings.setState({pet:'ears',customPets:[]})
  const originalQuery=page.document.querySelector.bind(page.document)
  Object.defineProperty(page.document,'querySelector',{configurable:true,value:(s:string)=>s==='[data-active-canvas-screen="settings"]'?(page.mounted()==='settings'?originalQuery('[data-active-canvas-screen]'):null):originalQuery(s)})
  let paintPreview=false
  let colorControl:ReturnType<typeof page.element>|undefined, appearanceSection:ReturnType<typeof page.element>|undefined
  const installSettings=()=>{
    page.mount('settings')
    const main=originalQuery('[data-active-canvas-screen]') as unknown as ReturnType<typeof page.element>
    const root=Object.assign(page.element({settingsRoot:''}),{scrollTop:0}), pet=page.element(), tile=page.element(), subscriptions=page.element(), reading=page.element(), about=Object.assign(page.element(),{scrollIntoView:()=>{}}), link=Object.assign(page.element(),{scrollIntoView:()=>{}}), appearance=page.element(), working=page.element(), editor=Object.assign(page.element(),{open:true})
    appearanceSection=appearance
    const themeCards=new Map<string,ReturnType<typeof page.element>>()
    const appearanceQueryAll=appearance.querySelectorAll
    appearance.querySelectorAll=selector=>{
      if(selector!=='[data-kept-theme]') return appearanceQueryAll(selector)
      return themeSwatches(hostStore.getState().themes,useSettings.getState().customTheme).map(swatch=>{
        let card=themeCards.get(swatch.id)
        if(!card) { card=Object.assign(page.element({keptTheme:swatch.id}),{scrollIntoView:()=>{}});card.parentElement=appearance;themeCards.set(swatch.id,card) }
        card.dataset.keptThemeRevision=themeCardRevision(swatch)
        return card
      })
    }
    colorControl=Object.assign(page.element({colorVerbsControl:'tool-color',colorVerbsTool:'read'}),{scrollIntoView:()=>{}})
    working.attrs.set('aria-label','Working verbs');working.parentElement=root
    appearance.attrs.set('aria-label','Day and night');appearance.parentElement=root;editor.parentElement=appearance;colorControl.parentElement=editor
    appearance.selectors.set('details[data-color-verbs-editor]',editor);appearance.selectors.set('[data-color-verbs-control]',colorControl)
    pet.attrs.set('aria-label','Pet');pet.parentElement=root;tile.parentElement=pet
    subscriptions.attrs.set('aria-label','Subscriptions');subscriptions.parentElement=root;reading.parentElement=subscriptions
    about.parentElement=root;link.parentElement=about
    subscriptions.selectors.set('[data-readings-subscriptions]',reading);root.selectors.set('[data-readings-about]',about);about.selectors.set('[data-about-link="author"]',link)
    const query=root.querySelectorAll;root.querySelectorAll=s=>s==='section[aria-label]'?[pet,subscriptions,appearance,working]:query(s)
    const mainQuery=main.querySelectorAll;main.querySelectorAll=s=>s==='[data-canvas-screen="settings"] > [data-ui-drive-content="settings"] > [data-settings-root]'?[root]:mainQuery(s)
    const preview=page.element({petMoodPreview:''});preview.parentElement=tile
    afterTest(t,registerPetControls(tile as unknown as HTMLElement,action=>{
      if(paintPreview&&action.kind==='pets-preview') queueMicrotask(()=>{
        tile.selectors.set('[data-pet-mood-preview]',preview)
        paintedPetPreviews.set(preview as unknown as Element,action)
      })
      return true
    }))
    afterTest(t,registerReading(reading as unknown as HTMLElement,hostStore.getState(),{kind:'subscriptions',value:{expanded:false,pi:null,claude:null,antigravity:null}}))
  }
  const stopRender=useView.subscribe(({screen},prev)=>{if(screen!==prev.screen)queueMicrotask(()=>screen==='settings'?installSettings():page.mount(screen))})
  afterTest(t,stopRender)
  afterTest(t,()=>connection.stop());connection.start()
  const timer=setTimeout(ready,5000)
  await live;clearTimeout(timer);assert.ok(isLive(store.getState())&&store.getState().snapshotReady)
  const run=(...args:string[])=>new Promise<{status:number|null;stdout:string;stderr:string}>((resolve,reject)=>{
    const child=spawn(process.execPath,[cli,...args],{cwd:temp,env:{HOME:temp,HOBKIN_HOME:home,PATH:process.env.PATH??''},stdio:['ignore','pipe','pipe']})
    let stdout='',stderr='';child.stdout.on('data',chunk=>{stdout+=chunk});child.stderr.on('data',chunk=>{stderr+=chunk});child.on('error',reject);child.on('close',status=>resolve({status,stdout,stderr}))
  })
  const receipt=async(...args:string[])=>{const reply=await run(...args,'--json');assert.equal(reply.status,0,`${args.join(' ')}: ${reply.stderr}`);assert.ok(!reply.stdout.includes(address.token));const payload=JSON.parse(reply.stdout) as {view:PresentationView;home:string};assert.equal(payload.home,home);return payload.view.presentation}
  const themeWrites=()=>hostLog.map(line=>JSON.parse(line) as {command:string;outcome:string}).filter(({command})=>command==='appearance.pick'||command==='appearance.rename').map(({command,outcome})=>[command,outcome])
  assert.equal((await receipt('subscriptions','show')).status,'unavailable');assert.equal(page.mounted(),'home')
  assert.equal((await receipt('stats','show')).status,'unavailable');assert.equal(page.mounted(),'home')
  // The fixture paints the native stats owner when the real stats store opens; no Settings mount.
  const statsPanel=page.element({uiDriveOverlay:'dialog',readingsStatsPanel:''});statsPanel.attrs.set('role','dialog');statsPanel.attrs.set('data-open','')
  const statsBody=page.element();statsBody.parentElement=statsPanel;statsPanel.selectors.set('[data-readings-stats]',statsBody)
  const stats={fps:0,slowestMs:null,refreshHz:null,viewportWidth:800,viewportHeight:600,heapBytes:null,hostMemoryBytes:null,homeBytes:null,backupBytes:null,cpuPercent:0,systemMemoryBytes:null,systemMemoryTotalBytes:null,conversations:null,running:0,recentRuns:null,tokens:null,estimatedUsd:null,model:null,usageEvidence:'unknown' as const,telemetryStale:null,modelUsage:[]}
  afterTest(t,registerReading(statsBody as unknown as HTMLElement,hostStore.getState(),{kind:'stats',value:stats}))
  const baseQueryAll=page.document.querySelectorAll.bind(page.document)
  Object.defineProperty(page.document,'querySelectorAll',{configurable:true,value:(selector:string)=>[...baseQueryAll(selector),...(useNerdStats.getState().open&&statsPanel.matches(selector)?[statsPanel]:[])]})
  afterTest(t,useNerdStats.subscribe(({open})=>{if(open)statsBody.focus();else page.content().focus();page.changed()}))
  assert.equal((await receipt('open','stats')).status,'applied');assert.equal(page.mounted(),'home')
  assert.deepEqual(await receipt('stats','show'),{kind:'stats-show',status:'applied',result:stats})
  useNerdStats.getState().setOpen(false)

  const list=await receipt('pets','list');assert.ok(list.kind==='pets-list'&&list.status==='applied',JSON.stringify(list));assert.equal(page.mounted(),'settings')
  await native.run('appearance.set',{palette:{background:'#282a36',surface:'#343746',text:'#f8f8f2',muted:'#b5b9d6',accent:'#bd93f9'},name:'Fixture Night'})
  const themes=await receipt('themes','list');assert.ok(themes.kind==='themes-list'&&themes.status==='applied',JSON.stringify(themes));assert.equal(themes.result.limit,12)
  const target=themes.result.choices.find(c=>c.title==='Fixture Night')!
  assert.ok(target,'the public list exposes the synthetic saved design')
  await native.run('appearance.set',{palette:{background:'#fff0d3',surface:'#fffaed',text:'#482b1b',muted:'#785b43',accent:'#b93224'},name:'Fixture Day'})
  assert.equal((await receipt('themes','rename',target.id,'Stale Night','--version',target.version)).status,'stale')
  assert.equal((await receipt('themes','use',target.id,'--version',target.version)).status,'stale')
  assert.deepEqual(themeWrites(),[],'a stale public rename and use never reach the host writer')
  const changedThemes=await receipt('themes','list')
  assert.ok(changedThemes.kind==='themes-list'&&changedThemes.status==='applied',JSON.stringify(changedThemes))
  const changedTarget=changedThemes.result.choices.find(c=>c.id===target.id)!
  assert.equal(changedThemes.result.current,'custom',JSON.stringify(changedThemes.result))
  assert.equal(changedTarget.visible,true,JSON.stringify(changedThemes.result))
  const targetSwatch=themeSwatches(hostStore.getState().themes,true).find(swatch=>swatch.id===target.id)!
  const targetCards=appearanceSection!.querySelectorAll('[data-kept-theme]').filter(card=>card?.dataset.keptTheme===target.id)
  assert.equal(targetCards.length,1)
  assert.equal(targetCards[0]?.dataset.keptThemeRevision,themeCardRevision(targetSwatch))
  assert.ok(changedTarget.version!==target.version,'a changed saved design snapshot gets a new public version')
  assert.equal(page.activeElement(),appearanceSection,'the native Settings owner stays focused for the fresh handoff')
  assert.equal((await receipt('themes','use',target.id,'--version',changedTarget.version)).status,'applied')
  assert.deepEqual(themeWrites(),[['appearance.pick','ok']])
  assert.equal(hostStore.getState().themes?.worn,target.id)
  assert.equal(hostStore.getState().themes?.showing,true)
  assert.deepEqual(hostStore.getState().appearance?.palette,targetSwatch.palette)
  const renamedThemes=await receipt('themes','list')
  assert.ok(renamedThemes.kind==='themes-list'&&renamedThemes.status==='applied',JSON.stringify(renamedThemes))
  const renamedTarget=renamedThemes.result.choices.find(c=>c.id===target.id)!
  assert.equal((await receipt('themes','rename',target.id,'Fresh Night','--version',renamedTarget.version)).status,'applied')
  assert.deepEqual(themeWrites(),[['appearance.pick','ok'],['appearance.rename','ok']])
  assert.equal(hostStore.getState().themes?.themes.find(c=>c.id===target.id)?.name,'Fresh Night')
  assert.equal(hostStore.getState().appearance?.name,'Fresh Night')
  const choice=list.result.choices.find(c=>c.ref==='none')!
  assert.equal((await receipt('pets','use','none','--version','a'.repeat(64))).status,'stale');assert.equal(useSettings.getState().pet,'ears')
  assert.equal((await receipt('pets','preview','none','happy','--version',choice.version)).status,'pending');assert.equal(useSettings.getState().pet,'ears')
  useSettings.setState({customPets:[{id:'fox',name:'Synthetic Fox',color:'#bb5555',eyes:'#ffeecc',body:'M35 185 L100 70 L165 185 Z',left:'M55 103 L42 38 L91 81 Z',right:'M145 103 L158 38 L109 81 Z'}]})
  const saved=await receipt('pets','list');assert.ok(saved.kind==='pets-list'&&saved.status==='applied')
  const fox=saved.result.choices.find(c=>c.ref==='custom:fox')!
  paintPreview=true
  assert.deepEqual(await receipt('pets','preview','custom:fox','sad','--version',fox.version),{kind:'pets-preview',ref:'custom:fox',mood:'sad',version:fox.version,status:'applied',result:{previewOnly:true}});assert.equal(useSettings.getState().pet,'ears')
  assert.equal((await receipt('pets','use','none','--version',choice.version)).status,'applied');assert.equal(useSettings.getState().pet,'none')
  assert.deepEqual(await receipt('subscriptions','show'),{kind:'subscriptions-show',status:'applied',result:{expanded:false,pi:null,claude:null,antigravity:null}})
  assert.deepEqual(await receipt('about','link','author'),{kind:'about-link',link:'author',status:'pending',result:'handoff'})
  useNerdStats.getState().setOpen(true)
  assert.deepEqual(await receipt('stats','show'),{kind:'stats-show',status:'applied',result:stats})
  page.dialog(true);assert.notEqual((await receipt('pets','list')).status,'applied');assert.notEqual((await receipt('stats','show')).status,'applied');page.dialog(false);useNerdStats.getState().setOpen(false)
  const color=await receipt('tool-color','set','read','#aabbcc');assert.deepEqual(color,{kind:'tool-color-set',tool:'read',color:'#aabbcc',status:'pending',result:{handoff:true}});assert.equal(page.activeElement(),colorControl)
  const [verbsPanel]=page.overlayStack('dialog');verbsPanel!.attrs.set('data-working-verbs-settings-panel','')
  const editor=Object.assign(page.element({colorVerbsControl:'working-verbs-list',colorVerbsAction:'thinking'}),{scrollIntoView:()=>{}});editor.parentElement=verbsPanel!;verbsPanel!.selectors.set('[data-color-verbs-control]',editor);verbsPanel!.focus()
  assert.deepEqual(await receipt('working-verbs','set','thinking','pondering'),{kind:'working-verbs-set',action:'thinking',text:'pondering',status:'pending',result:{handoff:true}});assert.equal(page.activeElement(),editor)
  page.overlayStack()
  const help=await run('pets','--help');assert.equal(help.status,0,help.stderr);assert.match(help.stdout,/pets list/);assert.match((await run('--help')).stdout,/subscriptions show/)
  assert.notEqual((await run('pets','use','none','--version','bad')).status,0)
  const normal=await run('ui','state','--json');assert.equal(normal.status,0,normal.stderr);assert.equal(Object.hasOwn(JSON.parse(normal.stdout).view,'presentation'),false)
})

import assert from 'node:assert/strict'
import {test} from 'node:test'
import {parseUiDrive} from 'hobkin/src/cli/ui-drive.mjs'
import {isShortcutSheetView,matchesShortcutSheet} from 'hobkin/src/cli/shortcut-sheet-contract.mjs'
import {isUiDriveAction,isUiDriveView} from '#shared/protocol/ui-drive.ts'
import {registerShortcutSheet} from '../src/app/shortcut-sheet-window.ts'
import {mountedPage} from './mounted-page-fixture.ts'

const selector='[data-active-canvas-screen="settings"] [data-canvas-screen="settings"] > [data-ui-drive-content]'

test('general shortcut syntax names a native Settings scope, not a tip or arbitrary key',()=>{
  const open=parseUiDrive('open',['shortcuts']);assert.ok('action' in open&&isUiDriveAction(open.action));
  assert.deepEqual(open,{action:{kind:'shortcut-sheet',op:'open'},json:false})
  assert.deepEqual(parseUiDrive('open',['settings','--section','keyboard']),{action:{kind:'open-settings',section:'keyboard'},json:false})
  assert.deepEqual(parseUiDrive('ui',['shortcuts','read','--json']),{action:{kind:'shortcut-sheet',op:'read'},json:true})
  for(const args of [['shortcuts','--scope','review'],['shortcuts','--scope','global'],['shortcuts','--keys','Cmd+R']])assert.throws(()=>parseUiDrive('open',args))
  assert.throws(()=>parseUiDrive('ui',['shortcuts','press','Cmd+R']))
  assert.equal(isUiDriveAction({kind:'shortcut-sheet',op:'close',key:'Escape'}),false)
})

test('native general sheet open/read/close require exact mount, prior focus, and sole dialog',async t=>{
  const page=mountedPage()
  const saved=new Map<string,PropertyDescriptor|undefined>()
  for(const [key,value] of Object.entries({location:{search:''},MutationObserver:page.Observer})){
    saved.set(key,Object.getOwnPropertyDescriptor(globalThis,key));Object.defineProperty(globalThis,key,{configurable:true,value})
  }
  t.after(()=>{for(const [key,value] of saved)value?Object.defineProperty(globalThis,key,value):Reflect.deleteProperty(globalThis,key)})
  const {createMountedUiDrive}=await import('../src/app/ui-drive-window.ts')
  saved.set('document',Object.getOwnPropertyDescriptor(globalThis,'document'));Object.defineProperty(globalThis,'document',{configurable:true,value:page.document})
  const {hostStore}=await import('../src/lib/host/client.ts'),{useView}=await import('../src/app/view-store.ts')
  const {useSetup}=await import('../src/features/onboarding/store.ts'),{useTour}=await import('../src/features/tour/store.ts'),{useVoice}=await import('../src/features/voice/store.ts')
  const oldHost=hostStore.getState(),oldView=useView.getState(),oldSetup=useSetup.getState(),oldTour=useTour.getState(),oldVoice=useVoice.getState()
  t.after(()=>{hostStore.setState(oldHost,true);useView.setState(oldView,true);useSetup.setState(oldSetup);useTour.setState(oldTour);useVoice.setState(oldVoice)})
  hostStore.setState({home:'/fixture/shortcut-sheet',epoch:73,link:'open',owner:{state:'live',limits:{images:0,imageBytes:0}},snapshotReady:true,snapshot:{...oldHost.snapshot,connection:'connected'}})
  useView.setState({screen:'settings',spotlight:false,veil:null,trail:[]})
  useSetup.setState({open:false});useTour.setState({open:false});useVoice.setState({open:false})
  page.mount('settings')
  const content=page.content(),priorControl=content.firstElementChild!
  const doc=page.document,query=doc.querySelector.bind(doc)
  // The mounted DOM fixture implements named selectors only. The production adapter receives the active content.
  doc.querySelector=((key:string)=>key===selector&&page.mounted()==='settings'?page.content():query(key)) as typeof doc.querySelector
  const trigger=page.mark('keys','button',{'data-ui-shortcuts-trigger':''}),panel=page.mark('shortcut-sheet','dialog',{'data-settings-shortcut-sheet':'','data-ui-drive-overlay':'dialog','data-open':''})
  const section=content.parentElement!,contains=section.contains
  section.contains=other=>other===trigger||contains(other)
  panel.parentElement=null;panel.isConnected=false
  const oldMatches=panel.matches;panel.matches=key=>key.includes(':not([data-closed])') ? oldMatches(key.replace(':not([data-closed])',''))&&!panel.hasAttribute('data-closed') : oldMatches(key)
  const list=page.element();list.parentElement=panel;list.textContent='⌘K Search anywhere\nEsc Back one place'
  panel.selectors.set('[data-ui-shortcut-list]',list)
  let opened=0,closed=0,previous:typeof priorControl|null=null,restore=true
  const registration=registerShortcutSheet(trigger as unknown as HTMLElement,{
    panel:()=>panel.isConnected?panel as unknown as HTMLElement:null,
    prior:()=>previous as unknown as HTMLElement,
    open:()=>{opened++;previous=page.activeElement();panel.isConnected=true;panel.focus();page.changed();return true},
    close:()=>{closed++;panel.isConnected=false;if(restore)previous?.focus();page.changed();return true},
  });t.after(registration)
  const drive=createMountedUiDrive(doc);t.after(()=>drive.dispose())
  const action=(op:'open'|'read'|'close')=>{const parsed=op==='open'?parseUiDrive('open',['shortcuts']):parseUiDrive('ui',['shortcuts',op]);assert.ok('action' in parsed);return parsed.action}
  const run=(op:'open'|'read'|'close')=>drive.run(action(op))
  assert.equal((await run('read')).ok,false,'printed help is not a mounted native sheet')
  page.dialog(true);assert.equal((await run('open')).ok,false);assert.equal(opened,0);page.dialog(false)
  priorControl.focus()
  const nativeMatches=priorControl.matches
  priorControl.matches=key=>key.includes('textarea')||nativeMatches(key)
  assert.equal((await run('open')).ok,false,'the driver cannot take focus from a dirty input');assert.equal(opened,0);assert.equal(page.activeElement(),priorControl)
  priorControl.matches=nativeMatches
  const open=await run('open');assert.ok(open.ok,JSON.stringify(open));assert.ok(isUiDriveView(open.view));assert.ok(isShortcutSheetView(open.view));assert.ok(matchesShortcutSheet(action('open'),open.view))
  assert.deepEqual(open.view.shortcutSheet,{op:'open',status:'displayed',text:list.textContent})
  assert.equal(page.activeElement(),panel)
  const read=await run('read');assert.ok(read.ok);assert.equal(read.view.shortcutSheet?.text,list.textContent)
  assert.equal((await run('open')).ok,false,'opening again must not replace the prior focus')
  priorControl.focus();assert.equal((await run('close')).ok,false,'no cancellation from a displaced focus');assert.equal(closed,0);panel.focus()
  assert.equal((await drive.run({kind:'open',screen:'work'})).ok,false,'no protected clickthrough')
  const state=await drive.run({kind:'state'});assert.ok(state.ok);assert.equal(state.view.shortcutSheet,undefined)
  page.dialog(true);assert.equal((await run('close')).ok,false);assert.equal(closed,0);page.dialog(false)
  hostStore.setState({epoch:74,link:'lost'});assert.equal((await run('close')).ok,false);hostStore.setState({epoch:73,link:'open'})
  const close=await run('close');assert.ok(close.ok,JSON.stringify(close));assert.ok(matchesShortcutSheet(action('close'),close.view));assert.equal(page.activeElement(),priorControl)
  assert.equal((await run('close')).ok,false)
  assert.equal(opened,1);assert.equal(closed,1)
  assert.equal(isShortcutSheetView({...close.view,shortcutSheet:{op:'close',status:'displayed',text:'Tip'}}),false)
  assert.equal(isShortcutSheetView({...open.view,overlayStack:['dialog','dialog']}),false)
  trigger.focus();assert.equal((await run('open')).ok,true);assert.equal((await run('close')).ok,true);assert.equal(page.activeElement(),trigger,'native trigger is restored if it was focused')
  assert.equal((await run('open')).ok,true)
  restore=false;const abort=new AbortController();const failed=drive.run(action('close'),abort.signal);abort.abort()
  assert.equal((await failed).ok,false,'no focus-restored receipt without exact prior focus')
  useView.setState({screen:'work'});page.mount('work');const before=opened
  assert.equal((await run('read')).ok,false);assert.equal((await run('open')).ok,false);assert.equal(opened,before);assert.equal(useView.getState().screen,'work','neither read nor qualified open navigates to Settings')
})

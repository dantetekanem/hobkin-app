import type { ExtensionsDriveAction, ExtensionsDriveReceipt } from 'hobkin/src/cli/extensions-command.mjs'
import type { ExtensionEntry, ExtensionsState } from '#shared/pi-resources/wire.ts'
import { hostStore, isLive } from '@/lib/host/index.ts'
import { extensionActions, useExtensions, type ExtensionActions } from '@/features/extensions/store.ts'
import { useView } from './view-store.ts'

export type ExtensionSelection = { path: string } | { source: string }
export interface ExtensionChoice { entry: ExtensionEntry; package: string | null; version: string | null }
export function extensionAt(state: ExtensionsState, path: string): ExtensionChoice | undefined {
  const entries = [...state.own.map(entry => ({entry, package:null,version:null})), ...state.builtIn.map(entry => ({entry, package:null,version:null})), ...state.packages.flatMap(pkg => pkg.extensions.map(entry => ({entry,package:pkg.source,version:pkg.version})))].filter(({entry})=>entry.path===path)
  return entries.length===1 ? entries[0] : undefined
}
export function selectionIn(state: ExtensionsState, target: ExtensionSelection) {
  return 'path' in target ? Boolean(extensionAt(state,target.path)) : state.packages.filter(pkg=>pkg.source===target.source).length===1
}
export interface ExtensionMount {
  root: HTMLElement
  select(target: ExtensionSelection | null): void
  prepare(choice: ExtensionChoice, on:boolean): void
}
let mount: ExtensionMount | undefined
export function mountExtensions(value: ExtensionMount) {
  mount=value
  return () => { if (mount===value) mount=undefined }
}

/** Route only to the real mounted native screen. The final effect of a switch requires its separate button. */
export async function dispatchExtensionsDrive(action: ExtensionsDriveAction, mayAct:()=>boolean, shown:(screen:string)=>boolean, actions:ExtensionActions=extensionActions(true)):Promise<ExtensionsDriveReceipt|undefined> {
  const origin=hostStore.getState()
  const current=()=>{const now=hostStore.getState();return mayAct()&&Boolean(origin.home)&&now.home===origin.home&&now.epoch===origin.epoch&&isLive(now)&&now.snapshotReady&&now.snapshot.connection==='connected'}
  if(!current())return
  if(useView.getState().screen!=='extensions')useView.getState().openScreen('extensions')
  const mounted=()=>mount?.root.isConnected&&shown('extensions')&&useView.getState().screen==='extensions'
  // Screen transition and normal mount read may finish after the route change. Never dispatch after the request expires.
  const expiry=Date.now()+2500
  while(current()&&Date.now()<expiry&&(!mounted()||(!useExtensions.getState().live&&action.op!=='refresh'))){
    await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()))
  }
  const targetMount=mount
  if(!current()||!mounted()||!targetMount)return
  const valid=()=>current()&&mount===targetMount&&mounted()
  const selection='path' in action?{path:action.path}:'source' in action?{source:action.source}:null
  if(selection && targetMount.root.querySelector('[data-extension-confirm]'))return
  // A cached list is cheap; exact detail and mutation preparation revalidate against current Pi discovery.
  if(action.op==='refresh'||selection)await actions.refresh()
  if(action.op==='check-updates')await actions.checkUpdates()
  if(!valid())return
  const catalog=useExtensions.getState().live
  if(!catalog||!catalog.readAt||catalog.error)return
  if(selection&&!selectionIn(catalog,selection))return
  if(action.op==='enable'||action.op==='disable'){
    const choice=extensionAt(catalog,action.path)
    if(!choice||catalog.problems.length||!valid())return
    targetMount.prepare(choice,action.op==='enable')
  }else if(selection) targetMount.select(selection)
  const details = () => {
    if (!selection) return true
    const key = 'path' in selection ? selection.path : selection.source
    const targets=Array.from(targetMount.root.querySelectorAll<HTMLElement>('[data-extension-selection]')).filter(el=>el.dataset.extensionSelection===key)
    if(targets.length!==1)return false
    if(action.op==='enable'||action.op==='disable')return Array.from(targetMount.root.querySelectorAll<HTMLElement>('[data-extension-confirm]')).filter(el=>el.dataset.extensionConfirm===key&&el.dataset.extensionIntent===action.op).length===1
    return true
  }
  const detailExpiry=Date.now()+2500
  while(valid()&&!details()&&Date.now()<detailExpiry) await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()))
  if(!valid()||!details()||useExtensions.getState().live!==catalog)return
  if(selection){
    const key='path' in selection?selection.path:selection.source
    Array.from(targetMount.root.querySelectorAll<HTMLElement>('[data-extension-selection]')).find(el=>el.dataset.extensionSelection===key)?.scrollIntoView({block:'nearest'})
  }
  return {op:action.op,status:action.op==='list'?'cached':action.op==='refresh'?'fresh':action.op==='check-updates'?'checked':action.op==='enable'||action.op==='disable'?'awaiting-user':'shown',catalog,selection,persisted:false,takesEffect:'next-engine-reload'}
}

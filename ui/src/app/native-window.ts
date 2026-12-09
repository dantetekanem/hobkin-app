import { invoke } from '@tauri-apps/api/core'
import { inMacWindow } from '@/lib/native.ts'
import { menus, RELOAD_ROUTE, isNativeState, type NativeWindowAction, type NativeState, type NativeWindowReceipt } from 'hobkin/src/cli/native-window-contract.mjs'

export const reloadSafeScreens = ['home','work','reports','agent','digest','project','proof'] as const
/** Reload only when the mounted app can account for its window-owned state. Unknown owners are protected. */
export function cleanReloadWindow({mounted,screen,blocked,draft,agentDraft,voice,editing}: {mounted:boolean;screen:string;blocked:boolean;draft:boolean;agentDraft:boolean;voice:boolean;editing:boolean}) {
 return mounted&&(reloadSafeScreens as readonly string[]).includes(screen)&&!blocked&&!draft&&!agentDraft&&!voice&&!editing
}

interface WindowPort {
  shell(op: Exclude<NativeWindowAction['op'],'retry'|'reload'|'menu'>, enabled?: boolean): Promise<unknown>
  recovery(): NativeWindowReceipt['recovery']
  retry(): boolean
  canReload?(): boolean
}
export async function driveNativeWindow(action:NativeWindowAction, mayAct:()=>boolean, port:WindowPort): Promise<NativeWindowReceipt> {
  if(!mayAct())throw Error('stale')
  let state=await port.shell('status')
  if(!isNativeState(state)||!mayAct())throw Error('unavailable')
  let effect:NativeWindowReceipt['effect']='observed',route:string|null=null
  if(action.op==='menu'){effect='human-handoff';route=menus[action.target]??null}
  else if(action.op==='reload'){
    if(!state.visible||state.minimized)throw Error('unavailable')
    if(port.canReload?.()){effect='reload-requested'}
    else if(port.recovery()==='window-error'){effect='human-handoff';route=RELOAD_ROUTE}
    else throw Error('unavailable')
  }
  else if(action.op==='retry'){
    if(!state.visible||state.minimized||port.recovery()!=='offline-paused'||!port.retry())throw Error('unavailable')
    effect='retry-requested'
  }else if(action.op!=='status'){
    state=await port.shell(action.op,action.op==='fullscreen'?action.enabled:undefined)
    if(!isNativeState(state))throw Error('unavailable')
    effect='applied'
  }
  if(!mayAct())throw Error('stale')
  return {op:action.op,state:state as NativeState,recovery:port.recovery(),effect,route}
}

let offline: {status:()=> 'clear'|'retrying'|'paused';retry:()=>void}|undefined
export function bindOfflineWindow(port: NonNullable<typeof offline>){ offline=port;return()=>{if(offline===port)offline=undefined} }
export function mountedNativeWindow(page:Document, canReload:()=>boolean){
 return (action:NativeWindowAction,mayAct:()=>boolean)=>{
  if(!inMacWindow()||page!==document)throw Error('unavailable')
  return driveNativeWindow(action,mayAct,{
   canReload:()=>canReload()&&mayAct(),
   shell:(op,enabled)=>invoke('hobkin_window',{op,enabled:enabled??null}),
   recovery:()=>{const p=page.getElementById('window-recovery');if(p&&!p.hidden)return 'window-error';const phase=page.defaultView?.hobkinRecovery?.status?.();if(phase!=='ready')return phase??'unknown';const status=offline?.status();return status==='paused'?'offline-paused':status==='retrying'?'offline-retrying':'ready'},
   retry:()=>{if(!offline||offline.status()!=='paused'||!mayAct())return false;offline.retry();return true},
  })
 }
}

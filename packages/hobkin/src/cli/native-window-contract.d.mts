export type NativeWindowAction = {kind:'native-window';op:'status'|'show'|'hide'|'focus'|'minimize'|'maximize'|'reload'|'retry'} | {kind:'native-window';op:'fullscreen';enabled:boolean} | {kind:'native-window';op:'menu';target:string}
export interface NativeState {visible:boolean;focused:boolean;fullscreen:boolean;minimized:boolean;maximized:boolean}
export interface NativeWindowReceipt {op:NativeWindowAction['op'];state:NativeState;recovery:'starting'|'unknown'|'ready'|'offline-paused'|'offline-retrying'|'window-error';effect:'observed'|'applied'|'human-handoff'|'retry-requested'|'reload-requested';route:string|null}
export const RELOAD_ROUTE: string
export const menus: Readonly<Record<string,string>>
export function isNativeState(v:unknown):v is NativeState
export function isNativeWindowAction(v:unknown):v is NativeWindowAction
export function isNativeWindowView(v:unknown):boolean
export function matchesNativeWindow(a:unknown,v:unknown):boolean

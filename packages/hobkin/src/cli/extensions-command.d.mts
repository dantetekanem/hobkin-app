import type { ExtensionsState } from '../../../../shared/pi-resources/wire.ts';
export type ExtensionsDriveAction = {kind:'extensions-drive'} & (
  | {op:'list'|'refresh'|'check-updates'}
  | {op:'open'}
  | {op:'show'|'open';path:string}
  | {op:'show'|'open';source:string}
  | {op:'enable'|'disable';path:string});
export type ExtensionsDriveReceipt = {op:ExtensionsDriveAction['op'];status:'cached'|'fresh'|'shown'|'checked'|'awaiting-user';catalog:ExtensionsState;selection:null|{path:string}|{source:string};persisted:false;takesEffect:'next-engine-reload'};
export type ExtensionsDriveView = {screen:'extensions';revision:number;visible:true;focus:null;overlay:null;overlayStack:[];selection:null;extensionsDrive:ExtensionsDriveReceipt};
export const EXTENSIONS_DRIVE_HELP:string;
export function parseExtensionsDrive(command:string,args:string[]): {action:ExtensionsDriveAction;json:boolean}|{help:true}|undefined;
export function isExtensionsDriveAction(v:unknown):v is ExtensionsDriveAction;
export function isExtensionsDriveView(v:unknown):v is ExtensionsDriveView;
export function matchesExtensionsDrive(a:unknown,v:unknown):v is ExtensionsDriveView;

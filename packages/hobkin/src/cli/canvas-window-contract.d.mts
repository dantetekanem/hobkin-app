export const canvasControls: readonly ['reload','save','close','external','saved-open','fallback','back','forward','release','take'];
export type CanvasControl = typeof canvasControls[number];
export type CanvasToolbarAction = {kind:'canvas-toolbar';op:'status';owner:string} | {kind:'canvas-toolbar';op:'action';owner:string;control:CanvasControl;revision:string};
export type CanvasToolbarReceipt = {owner:string;revision:string;controls:{id:CanvasControl;state:'enabled'|'disabled'|'unavailable'|'handoff'}[];receipt:null|{control:CanvasControl;status:'dispatched'|'human-handoff'}};
export function canvasOwner(v:unknown):v is string;
export function handoffControl(v:unknown):boolean;
export function isCanvasToolbarAction(v:unknown):v is CanvasToolbarAction;
export function isCanvasToolbarView(v:unknown):boolean;
export function matchesCanvasToolbar(a:unknown,v:unknown):boolean;

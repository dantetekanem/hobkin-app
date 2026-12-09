export type DirectionsEditorControl='close'|'stay'|'discard'|'revert'|'reload';
export type DirectionsEditorAction={kind:'directions-editor';op:'status'}|{kind:'directions-editor';op:DirectionsEditorControl;revision:string};
export type DirectionsEditorReceipt=DirectionsEditorAction & ({status:'unavailable'|'stale'|'pending'}|{status:'pending';result:{handoff:true}}|{status:'applied';result:{revision:string;controls:DirectionsEditorControl[]}|{effect:'warned'|'stayed'}});
export const DIRECTIONS_EDITOR_HELP:string;
export function parseDirectionsEditorArgs(args:readonly string[]):DirectionsEditorAction;
export function isDirectionsEditorAction(value:unknown):value is DirectionsEditorAction;
export function isDirectionsEditorReceipt(value:unknown):value is DirectionsEditorReceipt;
export function matchesDirectionsEditorReceipt(action:unknown,receipt:unknown):receipt is DirectionsEditorReceipt;

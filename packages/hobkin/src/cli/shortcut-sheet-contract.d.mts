export type ShortcutSheetAction = {kind:'shortcut-sheet';op:'open'|'read'|'close'};
export type ShortcutSheetReceipt = {op:'open'|'read';status:'displayed';text:string}|{op:'close';status:'focus-restored';text:null};
export function isShortcutSheetAction(value:unknown):value is ShortcutSheetAction;
export function isShortcutSheetView(value:unknown):value is {screen:'settings';revision:number;visible:true;overlay:null|'dialog';overlayStack:[]|['dialog'];selection:null;focus:string;shortcutSheet:ShortcutSheetReceipt};
export function matchesShortcutSheet(action:unknown,view:unknown):boolean;

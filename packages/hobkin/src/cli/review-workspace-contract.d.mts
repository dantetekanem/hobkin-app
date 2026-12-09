interface Identity { kind:'review-workspace'; id:string; head:string; layer:string }
type Op<F,O> = Identity & {family:F; op:O};
type Target<F,O> = Op<F,O> & {target:string};
type Value<F,O,V> = Op<F,O> & {value:V};
export type ReviewWorkspaceAction =
  | Op<'view','read'|'next'|'previous'|'first'|'last'|'back'|'forward'|'back-to-step'>
  | Target<'view','step'> | (Op<'view','number'>&{number:number}) | Value<'view','mode','story'|'roam'> | Value<'view','look','graph'|'code'>
  | Op<'graph','read'|'whole'|'fit'|'outline'|'reset-layout'|'next-zone'|'previous-zone'>
  | (Op<'graph','pan'>&{x:number;y:number}) | (Op<'graph','zoom'>&{percent:number})
  | Target<'graph','toggle-zone'|'toggle-group'> | (Target<'graph','move-node'>&{x:number;y:number}) | Value<'graph','flow','left-to-right'|'top-to-bottom'>
  | Target<'focus','node'|'find'> | Value<'focus','neighbor','up'|'down'|'left'|'right'> | Op<'focus','next-unseen'|'previous-unseen'>
  | Op<'outline','open'|'read'|'close'> | Value<'outline','filter',string> | Target<'outline','select'>
  | Op<'finder','open'|'read'|'close'> | Target<'finder','select'|'select-id'|'highlight'> | Value<'finder','filter',string> | Op<'shortcuts','open'|'read'|'close'>
  | Target<'seen','toggle'|'mark'|'unmark'|'toggle-file'>
  | Target<'wire','open'|'confirm'|'remove'|'restore'> | Op<'wire','close'|'next'>;
export interface ReviewOutlineState {status:'observed';open:boolean;query:string|null;rows:string[];focused:boolean}
export type ReviewOutlineReceipt = {status:'requested'} | ReviewOutlineState
export interface ReviewFinderState {status:'observed';query:string;active:string|null;rows:{id:string;title:string;subtitle:string|null}[]}
export type ReviewFinderReceipt = {status:'requested'} | ReviewFinderState
export interface ReviewWorkspaceReceipt {action:ReviewWorkspaceAction;state:{shortcutFocus?:'sheet'|'restored';outline?:ReviewOutlineReceipt;finderDetails?:ReviewFinderReceipt;panel:string|null;mode:'story'|'roam';look:'graph'|'code';step:string|null;stepNumber:number|null;focus:string[];whole:boolean;finder:boolean;outlineAsked:number;wire:string|null;flow:'left-to-right'|'top-to-bottom';seen:string[];remainingUnseen:number|null;removed:string[];confirmed:string[];viewport:{x:number;y:number;zoom:number}|null;stepIds:string[];pointed:string|null;moveKey:number;initialMoveKey:number;initialOutlineAsked:number;focusedGraph:boolean;foldedZones:string[];openedGroups:string[];affected:string[];initialViewport:{x:number;y:number;zoom:number}|null;markedAll:boolean;position:{x:number;y:number}|null;available:{nodes:string[];steps:string[];wires:string[];zones:string[];groups:readonly string[];files:string[]}|null}}
export function reviewWorkspaceHelp(family?:string):string|null;
export function isReviewWorkspaceAction(value:unknown):value is ReviewWorkspaceAction;
export function parseReviewWorkspaceArgs(command:string,args:readonly string[]):{action:ReviewWorkspaceAction;json:boolean}|undefined;
export function isReviewWorkspaceView(value:unknown):value is {screen:'review';revision:number;visible:true;focus:null;overlay:null|'dialog';selection:string;overlayStack:[]|['finder'|'shortcuts'];reviewWorkspace:ReviewWorkspaceReceipt};
export function matchesReviewWorkspace(action:unknown,value:unknown):boolean;

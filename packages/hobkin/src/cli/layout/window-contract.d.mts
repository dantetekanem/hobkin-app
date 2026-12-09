type Change = {kind:'layout'; ref:string};
type DividerIndex = {line:number|null; after:number};
export type LayoutAction =
  | {kind:'layout'; op:'show'}
  | (Change & {op:'join'|'move'; agent:string; target:string; side:'left'|'right'|'top'|'bottom'})
  | (Change & {op:'swap'; agent:string; target:string})
  | (Change & {op:'focus'|'separate'; agent:string})
  | (Change & {op:'resize'; target:'conversation'; width:number})
  | (Change & {op:'reset'; target:'conversation'})
  | (Change & DividerIndex & {op:'resize'; target:'grid'; direction:'less'|'more'})
  | (Change & DividerIndex & {op:'reset'; target:'grid'});
export interface LayoutReceipt {
  action: LayoutAction;
  ref: string;
  panes: {agent:string; left:number; top:number; width:number; height:number}[];
  focusedAgent: string|null;
  conversationWidth: number|null;
  dividers: (DividerIndex & {axis:'row'|'column'; position:number})[];
}
export interface UiDriveLayoutView {
  screen:'layout'; revision:number; visible:true; focus:null; overlay:null; selection:null; layout:LayoutReceipt;
}
export function isUiDriveLayoutAction(value:unknown): value is LayoutAction;
export function isLayoutReceipt(value:unknown): value is LayoutReceipt;
export function matchesLayoutReceipt(action:unknown, value:unknown): value is LayoutReceipt;
export function canApplyLayout(action:LayoutAction, before:LayoutReceipt|null): boolean;
export function matchesLayoutChange(action:LayoutAction, before:LayoutReceipt|null, after:LayoutReceipt): boolean;
export function isUiDriveLayoutView(value:unknown): value is UiDriveLayoutView;
export function projectLayoutWindowView(action:unknown, view:unknown, token?:string): UiDriveLayoutView;
export function parseLayoutArgs(command:string, args:readonly string[]): {action:LayoutAction; json:boolean};
export function formatLayout(layout:LayoutReceipt): string;
export const LAYOUT_HELP: string;

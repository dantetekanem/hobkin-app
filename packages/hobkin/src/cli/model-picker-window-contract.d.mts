export type PickerTarget = 'lead'|'fast'|'mid'|'high'|'max'
interface Guard {kind:'model-picker-window';draft:string;revision:number;generation:number}
export type ModelPickerAction = {kind:'model-picker-window';op:'status'} | (Guard & ({op:'cancel'} | ({target:PickerTarget} & ({op:'target'|'back'} | {op:'search';search:string} | {op:'highlight'|'choose';model:string}))))
export interface PickerBinding {model:string|null;effort:string|null}
export interface ModelPickerReceipt {op:ModelPickerAction['op'];draft:string;revision:number;generation:number;target:PickerTarget|null;search:string;highlight:string|null;options:string[];values:Record<PickerTarget,PickerBinding>;saved:Record<PickerTarget,PickerBinding>;activeLead:PickerBinding|null;chosenTarget?:PickerTarget;model?:string;effect:'inspected'|'opened'|'filtered'|'highlighted'|'drafted'|'back'|'discarded'}
export function isModelPickerAction(a:unknown): a is ModelPickerAction
export function matchesModelPickerView(a:unknown,v:unknown):boolean

export function isModelPickerView(v:unknown):boolean
export function parseModelPickerArgs(args:string[]):{action:ModelPickerAction,json:boolean}|{help:true}|undefined
export const MODEL_PICKER_HELP:string

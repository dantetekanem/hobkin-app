export type RoutineExactAction = {kind:'routine-exact';op:'marks'|'warm-disclosure';id:string}|{kind:'routine-exact';op:'pick-mark'|'expand-warm'|'collapse-warm';id:string;ref:string};
export type RoutineMarkRef={ref:string;key:string;type:'sky'|'timeline'};
export type RoutineExactReceipt={id:string;op:'marks';marks:RoutineMarkRef[]}|{id:string;op:'warm-disclosure'|'expand-warm'|'collapse-warm';ref:string;open:boolean}|({id:string;op:'pick-mark'}&RoutineMarkRef);
export const ROUTINE_EXACT_HELP:string;
export function isRoutineExactAction(value:unknown):value is RoutineExactAction;
export function isRoutineExactView(value:unknown):boolean;
export function matchesRoutineExact(action:unknown,value:unknown):boolean;
export function parseRoutineExactArgs(args:string[]):{action:RoutineExactAction;json:boolean};

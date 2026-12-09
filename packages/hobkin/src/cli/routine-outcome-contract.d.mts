export type RoutineOutcomeAction = {kind:'routine-outcome';id:string;op:'run'|'enable'|'disable'|'confirm';handoff:string};
export type RoutineOutcomeReceipt = Omit<RoutineOutcomeAction,'kind'> & ({status:'unobserved'|'pending'|'refused'|'deleted'}|{status:'run-returned';runId:string}|{status:'switch-saved';enabled:boolean;definition:string});
export const ROUTINE_OUTCOME_HELP:string;
export function isRoutineHandoff(v:unknown):v is string;
export function isNativeRunId(v:unknown):v is string;
export function isRoutineOutcomeAction(v:unknown):v is RoutineOutcomeAction;
export function parseRoutineOutcomeArgs(args:string[]):{action:RoutineOutcomeAction;json:boolean};
export function matchesRoutineOutcome(action:unknown,v:unknown):v is RoutineOutcomeReceipt;
export function matchesRoutineOutcomeView(action:unknown,v:unknown):boolean;

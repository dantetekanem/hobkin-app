export type RoutineDefinitionAction = {kind:'routine-definition';op:'draft'} | {kind:'routine-definition';op:'template'|'repair'|'delete'|'confirm'|'cancel';id:string};
export type RoutineDefinitionReceipt = {op:RoutineDefinitionAction['op'];id:string|null;status:'unsent'|'confirmation-required'|'human-handoff'|'cancelled';handoff?:string};
export const ROUTINE_DEFINITION_HELP: string;
export function parseRoutineDefinitionArgs(args:string[]):{action:RoutineDefinitionAction;json:boolean};
export function isRoutineDefinitionAction(value:unknown):value is RoutineDefinitionAction;
export function matchesRoutineDefinitionReceipt(action:unknown,receipt:unknown):receipt is RoutineDefinitionReceipt;

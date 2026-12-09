export type ColorVerbsWorkingAction = 'thinking'|'running'|'working';
export type ColorVerbsAction =
  | {kind:'tool-color-set';tool:string;color:string}
  | {kind:'tool-color-reset';tool:string}
  | {kind:'tool-color-reset-all'}
  | {kind:'working-verbs-set';action:ColorVerbsWorkingAction;text:string}
  | {kind:'working-verbs-reset'};
export type ColorVerbsReceipt = (ColorVerbsAction & {status:'pending'|'unavailable'}) | (ColorVerbsAction & {status:'pending';result:{handoff:true}});
export const COLOR_VERBS_SETTINGS_HELP: string;
export function isColorVerbsAction(value:unknown):value is ColorVerbsAction;
export function parseColorVerbsArgs(noun:string,args:readonly string[]):ColorVerbsAction;
export function isColorVerbsReceipt(value:unknown):value is ColorVerbsReceipt;
export function matchesColorVerbsReceipt(action:unknown,receipt:unknown):receipt is ColorVerbsReceipt;

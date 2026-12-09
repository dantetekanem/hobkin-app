export type HistoryWindowAction = {kind:'history-window'; op:'list'|'back'} | {kind:'history-window'; op:'open'; id:string};
export type HistoryWindowReceipt = {id:string|null};
export function historyWindowId(value:unknown): value is string;
export function isHistoryWindowAction(value:unknown): value is HistoryWindowAction;
export function isHistoryWindowView(value:unknown): boolean;
export function matchesHistoryWindow(action:unknown, view:unknown): boolean;

export type BackupWindowAction = {kind:'backup-window';op:'open'|'cancel';name:string;identity:string};
export type BackupWindowReceipt = {status:'awaiting-user'|'cancelled';name:string;identity:string};
export type BackupWindowView = {screen:'settings';revision:number;visible:true;focus:null;overlay:'dialog'|null;selection:null;backupWindow:BackupWindowReceipt};
export function isBackupWindowAction(a:unknown): a is BackupWindowAction;
export function parseBackupWindow(args:string[]): {action:BackupWindowAction;json:boolean};
export function isBackupWindowView(v:unknown): v is BackupWindowView;
export function matchesBackupWindow(a:unknown,v:unknown): v is BackupWindowView;

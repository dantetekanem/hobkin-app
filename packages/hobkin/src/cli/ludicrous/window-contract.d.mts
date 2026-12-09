export const LUDICROUS_PHASES: readonly ['planning', 'plan-ready', 'building', 'waiting', 'compiling', 'stopped', 'done'];
export interface LudicrousDestination { project?: string; run?: string; source?: 'preflight' | 'run'; phase?: typeof LUDICROUS_PHASES[number]; newProject?: 'open' | 'cancel' }
export interface LudicrousReceipt { source: 'preflight' | 'run'; project: string | null; run?: string; phase?: typeof LUDICROUS_PHASES[number]; result?: {url: string; draft: boolean}; newProject?: 'open' | 'cancelled' }
export type OpenLudicrousAction = {kind:'open-ludicrous'} & LudicrousDestination;
export interface UiDriveLudicrousView { screen:'ludicrous'; revision:number; visible:true; focus:null; overlay:null | 'detail'; selection:null; overlayStack:[] | ['detail-new-project']; ludicrous:LudicrousReceipt }
export function isLudicrousResult(value:unknown): value is NonNullable<LudicrousReceipt['result']>;
export function isUiDriveLudicrousAction(value: unknown): value is OpenLudicrousAction;
export function isLudicrousReceipt(value: unknown): value is LudicrousReceipt;
export function matchesLudicrousReceipt(action:unknown, receipt:unknown): receipt is LudicrousReceipt;
export function isUiDriveLudicrousView(value:unknown): value is UiDriveLudicrousView;
export function projectLudicrousWindowView(action:unknown, view:unknown, token?:string): UiDriveLudicrousView;
export function parseOpenLudicrousArgs(args:readonly string[]): {action:OpenLudicrousAction; json:boolean};

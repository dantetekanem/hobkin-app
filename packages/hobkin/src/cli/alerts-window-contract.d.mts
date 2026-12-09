type Destination = {to:'question'|'actions'|'chat'} | {to:'item'|'hobkin'|'review';id:string}
type NeedKind = 'question'|'item'|'hobkin'|'review'|'notice'|'digest'
type NoticePermission = 'granted'|'denied'|'prompt'|'unknown'|'unavailable'
type Reach = 'chime'|'soft'|'cue'
export type AlertResponse = 'still'|'end'|'snooze'|'dismiss'
export type AlertWindowAction = {kind:'alerts'} & ({op:'status'|'list'}|{op:'open';id:string}|{op:'respond';id:string;response:AlertResponse})
export interface RoutinePermission {routineId:string;enabled:boolean;approvedAt:number|null;chime:boolean}
export interface RoutineAlertRow {id:string;kind:'routine'|'focus-check';title:string;body:string;routineId:string;runId:string;blockId:string;driftId:string;at:number;expiresAt:number;state:'pending'|'banner'|'expired'|'unapproved'|'not-offered';responses:AlertResponse[]}
export interface NoticeAlertRow {id:string;kind:NeedKind;title:string;body:string;needId:string;destination:Destination;reach:Reach}
export type AlertWindowRow = RoutineAlertRow|NoticeAlertRow
export interface AlertWindowReceipt {op:AlertWindowAction['op'];home:string;connection:number;permission:NoticePermission;sound:boolean;quietHours:{enabled:boolean;start:string;end:string;suppressingChime:boolean};routines:RoutinePermission[];rows:AlertWindowRow[];navigation:null|{id:string;status:'revealed'}|{id:string;status:'human-handoff';response:AlertResponse;effect:'focus-answer'|'local-snooze'|'local-dismiss'}}
export const ALERTS_HELP:string
export function isAlertWindowAction(v:unknown):v is AlertWindowAction
export function isAlertWindowView(v:unknown):boolean
export function matchesAlertWindowReceipt(a:unknown,r:unknown):boolean
export function parseAlertsWindow(command:string,args:string[]):{action:AlertWindowAction,json:boolean}|{help:true}

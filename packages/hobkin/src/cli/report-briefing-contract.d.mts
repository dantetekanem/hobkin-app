export type BriefingAction = {kind:'report-briefing'}
export type BriefingDestination = {kind:'report'|'agent'|'routine';id:string} | {kind:'screen';id:'actions'}
export type BriefingRow = {label:string;detail:string;destination:BriefingDestination|null}
export interface BriefingReceipt { headline:string; sinceLastLook:BriefingRow|null; attention:BriefingRow[]; attentionMore:number; days:BriefingRow[]; now:BriefingRow[]; agentsMore:number; catchUpOffered:boolean }
export function isBriefingAction(value:unknown):value is BriefingAction
export function isBriefingView(value:unknown):boolean

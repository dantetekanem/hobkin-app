export const STATISTICS_FIELDS: readonly ['days','chart','from','to','project','item','follow','return'];
export const STATISTICS_CHARTS: readonly ['merged','first-pass','waiting','start-to-merge','ai-reviews','proofs','tokens','projects'];
export const LISTED_CHARTS: readonly ['merged','first-pass','waiting','start-to-merge'];
export type StatisticsChart = typeof STATISTICS_CHARTS[number];
export interface StatisticsDestination {tab:'statistics'; days?:7|30|90; chart?:StatisticsChart; from?:string; to?:string; project?:string; item?:string; follow?:true; return?:true}
/** On follow, the range and item identify the attested source, not a filter or item selection at the destination. */
export interface StatisticsReceipt extends StatisticsDestination {days:7|30|90}
export function validDay(value:unknown):value is string;
export function isStatisticsDestination(value:unknown):value is StatisticsDestination;
export function isStatisticsReceipt(value:unknown):value is StatisticsReceipt;
export function matchesStatisticsReceipt(action:unknown,receipt:unknown):receipt is StatisticsReceipt;
export function statisticsOverlay(value:unknown):'detail-decided'|null;

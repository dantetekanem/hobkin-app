type ReportType = 'all'|'scheduled'|'done'|'catch-up';
export type BrowseReportsAction = { kind:'report-browse' } & (
  { op:'list'|'unread'|'clear-category'|'clear-title'|'clear-routine'|'clear-unread'|'more' } |
  { op:'kind'; value:ReportType } |
  { op:'category'|'title'; value:string } |
  { op:'reader'|'newer'|'older'|'close'|'discuss'|'routine'; id:string } |
  { op:'fold'; id:string; fold:number }
);
export type BrowseReportsReceipt = {
  /** A category narrows routines only, so it is null for every other type. */
  kind:ReportType; category:string|null; routine:string|null; title:string; unread:boolean;
  counts:Record<ReportType,number>; categories:{value:string;count:number}[];
  rows:string[]; remaining:number; selected:string|null;
  reader:null|{shortAvailable:boolean;short:boolean;full:boolean;newer:boolean;older:boolean;discussed:boolean;folds:{index:number;label:string;open:boolean}[]};
};
export function isBrowseReportsAction(v:unknown):v is BrowseReportsAction;
export function isBrowseReportsView(v:unknown):v is {screen:'reports';revision:number;visible:true;focus:null;overlay:null;selection:null;overlayStack:[];reportBrowse:BrowseReportsReceipt};
export function matchesBrowseReports(action:unknown,view:unknown):boolean;

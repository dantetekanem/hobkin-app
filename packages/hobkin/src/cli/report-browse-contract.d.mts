export type BrowseReportsAction = { kind:'report-browse' } & (
  { op:'list'|'clear-category'|'clear-title'|'clear-routine'|'more' } |
  { op:'kind'; value:'all'|'scheduled'|'done' } |
  { op:'category'|'title'; value:string } |
  { op:'reader'|'newer'|'older'|'close'|'discuss'|'routine'; id:string } |
  { op:'fold'; id:string; fold:number }
);
export type BrowseReportsReceipt = {
  kind:'all'|'scheduled'|'done'; category:string|null; routine:string|null; title:string;
  counts:Record<'all'|'scheduled'|'done',number>; categories:{value:string;count:number}[];
  rows:string[]; remaining:number; selected:string|null;
  reader:null|{shortAvailable:boolean;short:boolean;full:boolean;newer:boolean;older:boolean;discussed:boolean;folds:{index:number;label:string;open:boolean}[]};
};
export function isBrowseReportsAction(v:unknown):v is BrowseReportsAction;
export function isBrowseReportsView(v:unknown):v is {screen:'reports';revision:number;visible:true;focus:null;overlay:null;selection:null;overlayStack:[];reportBrowse:BrowseReportsReceipt};
export function matchesBrowseReports(action:unknown,view:unknown):boolean;

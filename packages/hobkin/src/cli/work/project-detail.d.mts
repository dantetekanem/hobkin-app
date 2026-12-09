export interface ProjectDetailQuery { project:string }
export interface ProjectDetailReceipt {
  ok:true;home:string;epoch:string;enabled:boolean;
  project:{slug:string;name:string;state:'chosen'|'proposed'|'skipped'|'dropped';priority:'P0'|'P1'|'P2'|'P3';paused:boolean;repo:string|null};
  sections:{queue:number;working:{id:string;startedAt:string|null}[];waiting:number;merged:number|null;models:number|null;goals:number|null;readiness:boolean|null}|null;
  routes:{queue:string[];waiting:{key:string;review:string|null;pr:string|null}[];models:{spec:string;run:string|null}[];goals:{id:string;planner:string|null}[];readiness:{name:string;action:string|null;pr:string|null;item:string|null}[]}|null;
}
export function parseWorkProjectDetail(args:readonly string[]):ProjectDetailQuery|null;
export function runWorkProjectDetail(root:string,parsed:ProjectDetailQuery,deps?:{fetch?:(url:string,options:RequestInit)=>Promise<Response>}):Promise<ProjectDetailReceipt>;

export type ActionWindowAction={kind:'actions-window';op:'list'}|{kind:'actions-window';op:'show'|'open'|'discuss'|'review';id:string}|{kind:'actions-window';op:'link';id:string;ordinal:number}|{kind:'actions-window';op:'local-test';id:string;part?:'refresh'|'back'|'guide-1'|'guide-2'};
export interface ActionWindowRow {id:string;kind:string;source:string;target:string;status:'waiting';title:string;from:string;question:string;detail:string;references:Record<string,string>;review:boolean;links:{label:string;url:string}[];choices:{label:string;value:string}[];typed:boolean;dismiss:boolean;localTest:boolean;discuss:boolean}
export type ActionPreview={status:'closed'|'unavailable'}|{status:'ready';repo:string|null;head:string|null;candidate:string|null;dirty:boolean|null;guides:{label:string;path:string|null}[];focusedGuide:1|2|null};
export interface ActionWindowReceipt {op:ActionWindowAction['op'];rows:ActionWindowRow[];preview?:ActionPreview;handoff?:{status:'human-handoff';kind:'review'}|{status:'human-handoff';kind:'link';ordinal:number}}
export function isActionWindowRow(value:unknown):value is ActionWindowRow;
export function isActionWindowAction(value:unknown):value is ActionWindowAction;
export function isActionWindowView(value:unknown):boolean;
export function matchesActionWindow(action:unknown,view:unknown):boolean;
export function parseActionWindow(command:string,args:string[]):{action:ActionWindowAction;json:boolean}|{help:true};

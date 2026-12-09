export type CodeMove='read'|'next-file'|'prev-file'|'next-unseen'|'prev-unseen'|'first'|'last'|'next-line'|'prev-line'|'next-all'|'prev-all'|'next-hunk'|'prev-hunk'|'single'|'split'|'context'|'whole'|'mark'|'return'|'resume'|'focus'|'hide'|'larger'|'smaller'
export type CodeAction={kind:'review-detail';op:'code';id:string;repo:string;head:string;layer:string}&({file:string;side?:'added'|'deleted';lines?:string}|{move:CodeMove})
export type CodeLine={kind:'context'|'added'|'removed';oldLine:number|null;newLine:number|null;text:string}
export type CodeLineProjection={kind:'gap';hidden:number}|CodeLine|{kind:'split';left:CodeLine|null;right:CodeLine|null}
export type CodeReceipt={action:CodeAction;state:{look:'code'|'graph';file:string|null;side:'added'|'deleted'|null;start:number|null;end:number|null;text:string[];split:boolean;whole:boolean;seen:boolean;code:string|null;panelShare:number;binary:boolean;rows:CodeLineProjection[];rowsBefore:number;rowsOmitted:number}}
export const REVIEW_CODE_HELP:string
export function isCodeAction(v:unknown):v is CodeAction
export function parseCodeArgs(command:string,args:string[]):{action:CodeAction;json:boolean}|undefined
export function matchesCode(action:unknown,view:unknown):boolean

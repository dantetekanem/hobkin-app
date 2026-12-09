export type VerdictName='approve'|'approve-merge'|'request-changes'|'comment'|'discuss'|'discard'|'discard-branch'|'remove-review'
export type VerdictAction={op:'preview'|'submit';id:string;head:string;verdict:VerdictName;repo?:string}
export const REVIEW_VERDICT_HELP:string
export function parseReviewVerdictArgs(command:string,args:string[]):{action:VerdictAction;json:boolean}|undefined
export function runReviewVerdict(root:string,parsed:{action:VerdictAction;json:boolean},options?:{output?:{write(v:string):unknown};env?:NodeJS.ProcessEnv;fetchImpl?:typeof fetch;focusUi?:(root:string,request:{action:unknown;json:boolean},fetchImpl:typeof fetch)=>Promise<string>}):Promise<unknown>

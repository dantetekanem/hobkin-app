export type ReviewPrepareAction = { op: 'prepare'|'refresh'|'stop'|'make-stack'; id: string; head?: string; preview: boolean }
export type ReviewPrepareReceipt = { op: ReviewPrepareAction['op']; id:string; head:string; base:string; generation:string; status:'preview'|'admitted'|'stop-requested'|'already'|'refused'; run?:string|null; hobkin?:string; startedAt?:string|null }
export const REVIEW_PREPARE_HELP: string
export function parseReviewPrepareArgs(command:string,args:string[]): {action:ReviewPrepareAction;json:boolean}|undefined
export function runReviewPrepare(root:string, parsed:{action:ReviewPrepareAction;json:boolean}, options?:{output?:{write(value:string):unknown};env?:NodeJS.ProcessEnv}): Promise<ReviewPrepareReceipt>

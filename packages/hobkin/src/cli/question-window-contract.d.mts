import type { QuestionStep, StepReply } from '../../../../shared/protocol/question.ts'
export type QuestionWindowAction = {kind:'question-window'} & ({op:'current'} | {op:'open';id:string} | ({id:string;revision:string} & ({op:'answer';answers:StepReply[]} | {op:'step';step:number} | {op:'review'} | {op:'submit'} | {op:'defer'} | {op:'receipt'})))
export interface QuestionWindowReceipt {op:QuestionWindowAction['op'];id:string;revision:string;from:string;state:'waiting'|'open'|'review'|'human-submit'|'human-later'|'answered'|'deferred';at:number;steps:QuestionStep[];given:(StepReply|null)[]}
export function isQuestionStepReply(v:unknown):v is StepReply
export function isQuestionWindowAction(v:unknown):v is QuestionWindowAction
export function matchesQuestionWindowReceipt(a:unknown,r:unknown):r is QuestionWindowReceipt
export function isQuestionWindowView(v:unknown):boolean
export const QUESTION_HELP:string
export function parseQuestionsArgs(args:string[],input?:string):{help:true} | {action:QuestionWindowAction;json:boolean}

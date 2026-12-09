import type {CodeAction,CodeReceipt} from './review-code-contract.mjs'
import type {EvidenceAction,EvidenceReceipt} from './review-evidence-contract.mjs'
import type {NotesAction,NotesReceipt} from './review-notes-contract.mjs'
import type {VerdictFocusAction,VerdictFocusReceipt} from './review-verdict-focus-contract.mjs'
import type {SuggestionAction,SuggestionReceipt} from './review-suggestion-contract.mjs'
export type ReviewDetailAction=CodeAction|EvidenceAction|NotesAction|VerdictFocusAction|SuggestionAction
export type ReviewDetailReceipt=CodeReceipt|EvidenceReceipt|{action:NotesAction;state:NotesReceipt}|VerdictFocusReceipt|SuggestionReceipt
export const REVIEW_DETAIL_HELP:string
export function parseReviewDetailArgs(command:string,args:string[]):{action:ReviewDetailAction;json:boolean}|undefined
export function isReviewDetailAction(a:unknown):a is ReviewDetailAction
export function isReviewDetailView(v:unknown):boolean
export function matchesReviewDetail(a:unknown,v:unknown):boolean

type HandoffVerdict='approve'|'approve-merge'|'request-changes'|'comment'|'discuss'|'discard-branch'|'remove-review'
export type VerdictFocusAction={kind:'review-detail';op:'verdict-focus';id:string;repo:string;head:string;layer:string;verdict:HandoffVerdict}
export type VerdictFocusReceipt={action:VerdictFocusAction;state:{status:'human-handoff';control:string}}
export function isVerdictFocusAction(a:unknown):a is VerdictFocusAction
export function matchesVerdictFocus(a:VerdictFocusAction,view:unknown):boolean
export function repoWord(v:unknown):v is string

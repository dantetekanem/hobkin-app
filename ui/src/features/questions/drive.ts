import { isQuestionWindowAction, matchesQuestionWindowReceipt, type QuestionWindowAction, type QuestionWindowReceipt } from '../../../../packages/hobkin/src/cli/question-window-contract.mjs'
import type { PendingQuestion, StepReply } from '../../../../shared/protocol/question.ts'

export interface SheetDrive {
  revision: string
  current(): PendingQuestion | null
  apply(action: QuestionWindowAction): QuestionWindowReceipt | null
}
let mounted: SheetDrive | undefined
let receipt: QuestionWindowReceipt | undefined
let humanIntent: {revision:string;state:'answered'|'deferred'} | undefined
/** A trusted native gesture, not the idle clock or the CLI's staging request. */
export function markNativeQuestionTerminal(revision: string, state: 'answered'|'deferred') { humanIntent={revision,state} }
export function takeNativeQuestionTerminal(revision: string | undefined, state: 'answered'|'deferred'): boolean {
  const same = humanIntent?.revision === revision && humanIntent?.state === state
  if (same) humanIntent=undefined
  return same
}
/** Written only by the native bridge after the exact guarded host command succeeds. */
export function recordQuestionReceipt(result: QuestionWindowReceipt | undefined) { receipt = result }
export function mountQuestionDrive(sheet: SheetDrive): () => void {
  mounted = sheet
  return () => { if (mounted === sheet) mounted = undefined }
}
/** Only the mounted QuestionSheet supplies controls. No command or synthetic input is accepted here. */
export function driveQuestionWindow(action: QuestionWindowAction, signal: AbortSignal): QuestionWindowReceipt | undefined {
  if (signal.aborted || !isQuestionWindowAction(action)) return
  if (action.op === 'receipt') return matchesQuestionWindowReceipt(action, receipt) ? receipt : undefined
  const sheet = mounted
  if (!sheet) return
  const pending = sheet.current()
  if (!pending?.revision || pending.revision !== sheet.revision || ('id' in action && action.id !== pending.id) || ('revision' in action && action.revision !== pending.revision)) return
  // An agent must not preselect Start or move focus to its submit control.
  if (pending.workStart && action.op !== 'current') return
  const result = sheet.apply(action)
  if (!result || signal.aborted || mounted?.revision !== pending.revision || mounted.current()?.revision !== pending.revision) return
  // Staging and opening can replace the React binding. Observe the new binding after its commit.
  if (action.op === 'open' || action.op === 'answer' || action.op === 'step' || action.op === 'review') {
    const observed = mounted.apply({kind:'question-window',op:'current'})
    if (!observed || (action.op === 'open' && observed.state === 'waiting')) return
    const verified = {...observed, op:action.op}
    return matchesQuestionWindowReceipt(action, verified) ? verified : undefined
  }
  return matchesQuestionWindowReceipt(action, result) ? result : undefined
}

/** Input must match the actual order of the sheet rather than click order. */
export function orderedReply(choices: readonly {value:string}[], reply: StepReply): boolean {
  if ('values' in reply && JSON.stringify(reply.values) !== JSON.stringify(choices.map(c=>c.value).filter(v=>reply.values.includes(v)))) return false
  return !('typed' in reply) || reply.typed === undefined || reply.typed.trim() === reply.typed
}

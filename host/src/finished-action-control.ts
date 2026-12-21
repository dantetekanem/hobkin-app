import { createHash, randomUUID } from 'node:crypto'
import type { HobkinSnapshot } from 'hobkin/src/cli/application.mjs'
import { readMode, readProjects, readItems } from 'hobkin/src/cli/work/store.mjs'
import { validFinishedAction, finishedActionHandoff } from 'hobkin/src/cli/work/finished-actions-access.mjs'
import { workReader } from './work-items.ts'
import type { SheetConfirmation } from './confirm-sheet.ts'
import { finishedActionRowVersion } from '../../shared/protocol/finished-action-navigation.ts'
import type { ChangeChoice } from '../../shared/protocol/work.ts'

export interface FinishedRequest { v: 1; project: string; item: string; head: string; action: string; preview: boolean; generation?: string; note?: string }
export interface FinishedActionSeat { home: string; epoch: string; dataRoot: string; app: object; snapshot: HobkinSnapshot }
export type FinishedActionError = 'invalid' | 'stale' | 'unavailable' | 'cancelled' | 'busy' | 'forbidden' | 'unauthorized'
export const failedFinishedAction = (code: FinishedActionError) => ({ ok: false as const, error: { code } })
export interface ExactFinishedObservation {
  identity: unknown
  version: string
  label: string
  effect: string
  workEnabled: boolean
  prompt: string
  confirmation?: SheetConfirmation
}
const choice: Record<string, ChangeChoice> = { merge: 'merge', 'merge-pr': 'mergePr', 'refresh-merge': 'refreshMerge', 'review-again': 'review', rebase: 'rebase', done: 'done', decline: 'decline', 'close-without-merge': 'done' }
const plain = (value: unknown): value is string => typeof value === 'string' && value.length <= 2048 && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value)
const digest = (data: unknown) => createHash('sha256').update(JSON.stringify(data)).digest('hex')

function finishedActionConfirmation(
  action: string,
  title: string,
  projectName: string,
  stack: { layer: number; of: number } | undefined,
  workLive: boolean,
  note: string | undefined,
): SheetConfirmation {
  const question = action === 'review-again' ? 'Review again in Change Review?'
    : action === 'merge' ? 'Merge this change locally?'
    : action === 'merge-pr' ? 'Merge this pull request?'
    : action === 'refresh-merge' ? 'Update this change for review?'
    : action === 'rebase' ? 'Rebase this branch?'
    : action === 'reply' ? 'Open a draft reply in Work?'
    : action === 'ask-changes' ? 'Ask for changes in Work?'
    : action === 'decline' ? 'Decline this change?'
    : 'Close this change without merging?'
  const targetLine = `“${title}” in ${projectName}${stack ? ` (layer ${stack.layer} of ${stack.of})` : ''}.`
  const effectLine = action === 'review-again' ? 'Opens Review again in Work for Change Review. Nothing runs until you confirm it there.'
    : action === 'merge' ? 'Opens the local merge handoff in Work. Nothing merges until you confirm it there.'
    : action === 'merge-pr' ? 'Opens the pull request merge handoff in Work. Nothing merges until you confirm it there.'
    : action === 'refresh-merge' ? 'Opens the update request in Work. Confirm it there to rebase and run checks. Review and approve the result separately.'
    : action === 'rebase' ? (workLive ? 'Opens the rebase handoff in Work. Nothing runs until you confirm it there.' : 'Opens the rebase handoff in Work. Work is off or paused right now, and nothing runs until you confirm it there.')
    : action === 'reply' ? 'Places your reply as an unsent draft in Work. Nothing is sent until you confirm it there.'
    : action === 'ask-changes' ? 'Places your change request as an unsent draft in Work. Nothing is sent until you confirm it there.'
    : action === 'decline' ? 'Opens the Decline handoff in Work. The branch and PR stay as they are, and nothing changes until you confirm it there.'
    : 'Opens the Close without merging handoff in Work. The branch and PR stay as they are, and nothing changes until you confirm it there.'
  const detail = note ? `${targetLine}\n${effectLine}\n\nDraft: “${note}”` : `${targetLine}\n${effectLine}`
  return { from: 'Work', question, detail, approveLabel: 'Continue' }
}

/** Use the exact visible finished row and its offered menu choice. Never resolve a prefix, or select a stack's bottom row instead. */
export function inspectFinishedAction(seat: FinishedActionSeat, request: FinishedRequest): ExactFinishedObservation | null {
  // Rebuild the same projection as the mounted Work screen, including its Left for you group. Do not query a remote.
  const work = workReader(() => seat.dataRoot, () => null)(seat.snapshot)
  if (!work) return null
  const mode = readMode(seat.dataRoot)
  if (mode.enabled !== work.enabled) return null
  const projects = readProjects(seat.dataRoot).filter(project => project.slug === request.project)
  const allFinished = work.finished.flatMap(group => group.changes)
  const rows = allFinished.filter(row => row.slug === request.project && row.item === request.item)
  if (projects.length !== 1 || rows.length !== 1) return null
  const [project] = projects
  const [row] = rows
  if (!row || !project || !row.nativeIdentity || row.head !== request.head || !row.branch) return null
  // A malformed/ambiguous stack is not a singleton, and no layer is silently substituted.
  type RawRow = { slug: string; item: string; stack?: unknown; left?: unknown }
  const waiting = seat.snapshot.waiting as { branches?: RawRow[]; yours?: RawRow[] } | undefined
  const raw = [...(waiting?.branches ?? []), ...(waiting?.yours ?? [])].filter(branch => branch.slug === request.project && branch.item === request.item)
  const items = readItems(seat.dataRoot, request.project).filter(item => item.id === request.item)
  const item = items[0]
  if (raw.length !== 1 || (raw[0]?.stack != null && !row.stack) || items.length !== 1 || !item || !['branch', 'pr', 'done'].includes(item.state) || item.closedByUser || item.branch !== row.branch || (item.pr ?? null) !== row.pr || item.updatedAt !== row.at || item.refreshForReview || item.withMainAgent) return null
  if (row.stack) {
    const stack = row.stack
    const layers = allFinished.filter(layer => layer.slug === row.slug && layer.stack?.id === stack.id)
    if (layers.length !== stack.of || new Set(layers.map(layer => layer.stack?.layer)).size !== layers.length || layers.some(layer => layer.stack?.of !== stack.of)) return null
  }
  const action = request.action
  const reply = action === 'reply' || action === 'ask-changes'
  if (reply && (action === 'reply') !== Boolean(row.left)) return null
  const offered = reply ? null : row.choices.find(candidate => candidate.value === choice[action])
  if (!reply && !offered) return null
  const label = reply ? (action === 'reply' ? 'Reply to its note' : 'Ask for changes') : action === 'review-again' ? 'Review again (Change Review)' : offered!.label
  const effect = action === 'review-again' ? 'Run Change Review again, not a queued Work review.'
    : action === 'refresh-merge' ? 'Request an update and fresh checks. The result needs a new review and approval.'
    : reply || action === 'rebase' ? `Send a request${mode.enabled && !project.paused ? ' to Work (subject to holds)' : ' only when unheld (Work-off or paused refuses this pinned request; offer it again once Work resumes)'}; no run is attested.`
    : action === 'merge-pr' ? 'Merge the PR on its own host; requires the existing checks and approval.'
    : action === 'merge' ? 'Merge locally at this head; requires existing landing checks.'
    : action === 'decline' ? 'Say no to this Work item; hobkin learns from it. Its branch and PR stay as they are.'
    : 'Mark the Work item done (close without merging); its branch and PR stay as they are.'
  const repository = project.path ?? project.remote
  const title = row.title?.trim() ?? ''
  const projectName = (row.project || project.name || row.slug).trim()
  if (!plain(repository) || !plain(row.branch) || (row.pr !== null && !plain(row.pr)) || !plain(label)) return null
  if (!plain(title) || !title || title === row.item || title === row.key || !plain(projectName) || !projectName) return null
  const confirmation = finishedActionConfirmation(action, title, projectName, row.stack, mode.enabled && !project.paused, request.note)
  const prompt = `${confirmation.question}\n${confirmation.detail}`
  return { identity: { mode, project, row, raw, item, confirmation }, version: finishedActionRowVersion(row), label, effect, workEnabled: mode.enabled, prompt, confirmation }
}

interface Options {
  capture(): FinishedActionSeat | null
  confirmSheet?: (request: SheetConfirmation, signal: AbortSignal) => Promise<boolean>
  confirm?: (prompt: string, signal: AbortSignal) => Promise<boolean>
  inspect?: typeof inspectFinishedAction
  now?: () => number
  timeoutMs?: number
}
interface Ticket { home: string; epoch: string; root: string; app: object; fingerprint: string; intent: string; expires: number }
/** The handoff is only an exact human acknowledgement, never approval to perform a row verb. The Work controls retain their own authority. */
export class FinishedActionControl {
  private tickets = new Map<string, Ticket>()
  private busy = false
  private readonly options: Options
  constructor(options: Options) { this.options = options }
  async run(request: FinishedRequest, home: string, epoch: string, signal: AbortSignal) {
    if (!validFinishedAction(request)) return failedFinishedAction('invalid')
    const generation = request.generation ?? randomUUID()
    const ticket = this.tickets.get(generation)
    if (!request.preview) this.tickets.delete(generation)
    if (signal.aborted) return failedFinishedAction('cancelled')
    const now = this.options.now ?? Date.now
    const seat = this.options.capture()
    if (!seat || seat.home !== home || seat.epoch !== epoch) return failedFinishedAction('stale')
    const inspect = this.options.inspect ?? inspectFinishedAction
    const intent = digest([request.project, request.item, request.action, request.head, request.note ?? null])
    let observed: ExactFinishedObservation | null
    try { observed = inspect(seat, request) } catch { return failedFinishedAction('unavailable') }
    if (!observed) return failedFinishedAction('stale')
    const fingerprint = digest(observed.identity)
    const expires = request.preview ? now() + 60_000 : ticket?.expires ?? 0
    const receipt = { ok: true as const, home, generation, preview: request.preview, project: request.project, item: request.item, head: request.head, action: request.action, version: observed.version, expires, label: observed.label, effect: observed.effect, workEnabled: observed.workEnabled }
    if (request.preview) {
      const currentTime = now()
      for (const [id, prior] of this.tickets) if (prior.expires <= currentTime) this.tickets.delete(id)
      if (this.tickets.size >= 128) this.tickets.delete(this.tickets.keys().next().value!)
      this.tickets.set(generation, { home, epoch, root: seat.dataRoot, app: seat.app, fingerprint, intent, expires })
      return { ...receipt, status: 'preview' as const }
    }
    if (!ticket || ticket.home !== home || ticket.epoch !== epoch || ticket.root !== seat.dataRoot || ticket.app !== seat.app || ticket.fingerprint !== fingerprint || ticket.intent !== intent || ticket.expires <= now()) return failedFinishedAction('stale')
    if (this.busy) return failedFinishedAction('busy')
    if (this.options.confirmSheet && !observed.confirmation) return failedFinishedAction('stale')
    if (!this.options.confirmSheet && !this.options.confirm) return failedFinishedAction('unavailable')
    this.busy = true
    signal = AbortSignal.any([signal, AbortSignal.timeout(this.options.timeoutMs ?? 60_000)])
    try {
      const accepted = this.options.confirmSheet
        ? await this.options.confirmSheet(observed.confirmation!, signal)
        : await this.options.confirm!(observed.prompt, signal)
      if (accepted !== true || signal.aborted) return failedFinishedAction('cancelled')
      const current = this.options.capture()
      if (!current || current.home !== home || current.epoch !== epoch || current.dataRoot !== seat.dataRoot || current.app !== seat.app || ticket.expires <= now()) return failedFinishedAction('stale')
      const fresh = inspect(current, request)
      if (!fresh || digest(fresh.identity) !== fingerprint || fresh.version !== observed.version) return failedFinishedAction('stale')
      // No automatic fallback, including on retry. This attests human acknowledgement of this immutable handoff only.
      return { ...receipt, status: 'awaiting-user' as const, handoff: finishedActionHandoff(request, observed.version, expires, home) }
    } catch { return failedFinishedAction(signal.aborted ? 'cancelled' : 'unavailable') }
    finally { this.busy = false }
  }
}

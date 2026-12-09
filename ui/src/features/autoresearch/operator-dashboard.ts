import { autoresearchScope, eligibleAutoresearch, type AutoresearchView } from '#shared/protocol/autoresearch.ts'
import { dashboardOf } from '#shared/autoresearch/dashboard.ts'
import type { Line } from '#shared/autoresearch/format.ts'
import { hobkinAgentId, type HobkinSummary } from '#shared/protocol/hobkins.ts'
import type { AutoresearchReceipt } from 'hobkin/src/cli/autoresearch-window-contract.mjs'
import { rowsFor, runningLine, widgetFace, widgetLine } from './widget.ts'
import type { RunningExperiment } from './widget.ts'
const printable = (text: string) => text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, c => `\\u{${c.codePointAt(0)!.toString(16)}}`).slice(0, 4096)
const plain = (line: Line) => printable(line.map(span => span.text).join(''))
// The UI drive transport caps a whole response at 64 KiB; keep margin for its envelope.
const MOST_RECEIPT = 48 * 1024
const sizeOf = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length
export const mountedAutoresearch = new WeakMap<Element, AutoresearchReceipt>()
/** Same view, widget decision, dashboard and row limit used by the native panel. Off is a projected source, not a visible widget. */
export function projectAutoresearch(hobkin: HobkinSummary, view: AutoresearchView | null, error: string | null, opened: boolean, width: number, running: RunningExperiment | null): AutoresearchReceipt | undefined {
  if (!eligibleAutoresearch(hobkin) || view?.homeDiscussion) return
  const face = widgetFace(view, running, hobkin)
  const visibleLog = face.kind === 'dashboard' || face.kind === 'paused' ? face.log : null
  const log = visibleLog ?? view?.log ?? null
  const rowLimit = rowsFor(width || Infinity, opened && visibleLog !== null)
  const displayed = log?.runs.slice(rowLimit === 0 ? 0 : -rowLimit) ?? []
  const displayedMetrics = new Set(displayed.flatMap(run => Object.keys(run.metrics)))
  const secondary = log?.secondary.filter(({name}) => displayedMetrics.has(name)) ?? []
  const clippedMetrics = Math.max(0, secondary.length - 27)
  // Preserve the native summary (even if its best run is not in the retained table). Bound table columns separately.
  const nativeSummary = log?.runs.length ? dashboardOf(log, { rows: 1 }) : null
  const table = log?.runs.length ? dashboardOf({...log, secondary: secondary.slice(0,27)}, { rows: rowLimit }).table : null
  const summary = nativeSummary ? [printable(nativeSummary.title), ...nativeSummary.summary.map(plain)] : []
  if (view?.log) summary.push('Runs are recorded in checkout files, not tagged with the conversation that wrote them.')
  if (view?.activationRecorded === false) summary.push('No activation record in this conversation; phase is the native checkout default.')
  if (clippedMetrics) summary.push(`${clippedMetrics} secondary metric columns not included in this bounded receipt.`)
  if (face.kind === 'dashboard' && face.running && log) summary.push(plain(runningLine(log.earlier + log.runs.length + 1, face.running)))
  if (face.kind === 'paused' || face.kind === 'awaiting' || face.kind === 'starting') summary.unshift(plain(widgetLine(face)))
  const problem = error ?? view?.problem ?? null
  const receipt: AutoresearchReceipt = { id: hobkin.id, scope: autoresearchScope(hobkin), conversationState: hobkin.state, turn: hobkin.turns, run: hobkin.run, workDir: printable(view?.workDir ?? hobkin.cwd),
    phase: error ? 'unavailable' : view?.phase ?? 'unrecorded', problem: problem === null ? null : printable(problem),
    playbook: view?.playbook ?? null, nativeVisible: face.kind !== 'none', showing: visibleLog ? opened ? 'all' : 'recent' : 'none',
    summary, columns: table?.columns.map(line => plain(line).slice(0,256)) ?? [], rows: table?.rows.map(row => row.map(plain)) ?? [], earlier: table?.earlier ?? 0, resume: null }
  if (sizeOf(receipt) > MOST_RECEIPT && receipt.rows.length) {
    const all = receipt.rows, previouslyEarlier = receipt.earlier
    // Search for the largest suffix that fits, never claim omitted rows were included.
    let low = 0, high = all.length
    while (low < high) {
      const mid = Math.floor((low + high + 1) / 2)
      if (sizeOf({...receipt, rows: all.slice(all.length-mid)}) <= MOST_RECEIPT - 512) low = mid
      else high = mid - 1
    }
    receipt.rows = all.slice(all.length-low)
    receipt.earlier = previouslyEarlier + all.length-low
    receipt.summary.push(`${all.length-low} older visible rows not included in this bounded receipt; the native table is unchanged.`)
  }
  return receipt
}

/** The receipt comes from the mounted dashboard only; a hidden retained screen is not a source. */
export function readMountedAutoresearch(page: Document, id: string, scope: string): AutoresearchReceipt | undefined {
  const active = page.querySelector<HTMLElement>('[data-active-canvas-screen]')
  if (active?.dataset.activeCanvasScreen !== `agent:${hobkinAgentId(id)}`) return
  const nodes = [...active.querySelectorAll('[data-autoresearch-source]')].filter(node => node.getAttribute('data-autoresearch-source') === id)
  if (nodes.length !== 1) return
  const receipt = mountedAutoresearch.get(nodes[0]!)
  return receipt?.scope === scope ? receipt : undefined
}

import { isLocalPage, type CanvasState } from '#shared/protocol/canvas.ts'
import type { RunSummary } from '#shared/protocol/snapshot.ts'
import type { FinishedChange } from '#shared/protocol/work.ts'
import { worldAvailable, worldSlugs, type WorldProjects } from '../work/world-projects.ts'
import { finishedReviewId } from '../review/entry.ts'
import { rowOffersStack } from '../review/stack-start.ts'
import { KEY_LIST } from '../../app/key-list.ts'
import { shortcutLesson, type Lesson } from './lessons.ts'

export interface Opportunity { lesson: Lesson; key: string; subject?: string; dream?: true }
export interface TipContext {
  screen: string
  shortcuts?: boolean
  projects?: WorldProjects
  runs?: readonly RunSummary[]
  changes?: readonly FinishedChange[]
  codeProjects?: readonly string[]
  project?: string | null
  canvas?: CanvasState | null
  memoryStamp?: string
  board?: boolean
  widget?: string
  helper?: string
  schedule?: string
  researcher?: string
  skillRun?: string
  proof?: string
  report?: string
  catchUp?: string
  decision?: string
  typedAnswer?: string
  models?: boolean
  reports?: readonly { scheduleId?: string; outcome: string; body: string }[]
  /** Facts known only to the mounted feature, e.g. a review with an actual origin or enough waiting rows. */
  local?: readonly Opportunity[]
}

/** Only stable local IDs enter the decision ledger. No drafts, report bodies, timestamps of renders or routine names. */
export function observeTips(c: TipContext): Opportunity[] {
  const found: Opportunity[] = [...(c.local ?? [])]
  const add = (lesson: Lesson, evidence: string | null | undefined | false) => {
    if (evidence) found.push({ lesson, key: evidence })
  }
  const on = (...places: string[]) => places.includes(c.screen)
  if (on('home', 'work', 'project')) {
    const selected = worldSlugs(c.projects)
    const assigned = c.runs?.filter(r => r.id && r.kind !== 'main' && r.state === 'running' && selected.has(r.work?.slug ?? '')) ?? []
    if (worldAvailable(c.projects) && new Set(assigned.map(r => r.work?.slug)).size > 1) {
      add('world', JSON.stringify(assigned.map(r => [r.id, r.work?.slug]).sort()))
    }
    add('helpers', c.helper); add('agent-wake', c.schedule); add('loaded-skills', c.skillRun)
    add('counterexample', c.proof)
    add('durable', c.runs?.find(r => r.id && r.work?.item && r.state === 'running')?.id)
  }
  if (on('reports', 'home')) { add('report-reply', c.report); add('catch-up', c.catchUp) }
  if (on('actions', 'home')) { add('own-answer', c.typedAnswer); add('discuss', c.decision) }
  if (c.canvas?.open) {
    const rev = String(c.canvas.revision ?? 0)
    if (c.canvas.kind === 'drawing') add(on('canvas') ? 'redraw' : 'canvas-return', rev)
    if (c.canvas.url && isLocalPage(c.canvas.url)) add('canvas-preview', rev)
  }
  if (on('home')) { add('refresh-widget', c.widget); add('widgets', c.board && 'board') }
  if (on('integrations')) add('integrations', 'integrations')
  if (on('memory') && c.memoryStamp) { add('memory', c.memoryStamp); add('expiry', c.memoryStamp) }
  if (on('settings')) { add('tiers', c.models && 'models'); add('directions', 'settings') }
  if (on('work', 'project', 'home')) {
    for (const change of c.changes ?? []) {
      if (on('project') && change.slug !== c.project) continue
      const key = JSON.stringify([change.key, change.head])
      if (change.scoring?.scores.some(s => s.evidence && s.score !== null) && !change.scoring.stale) add('grades', key)
      if (finishedReviewId(change, true) && !change.stack && rowOffersStack({ lines: change.size?.lines })) add('stack', key)
      if (c.codeProjects?.includes(change.slug) && (change.pr || change.branch)) {
        found.push({ lesson: 'try-it', key, subject: change.key })
      }
    }
    if (on('project')) add('plan', c.project)
    if (on('work')) add('non-code', 'work')
  }
  add('benchmark', c.researcher)
  if (c.shortcuts) {
    // A screen visit is an occasion, not a timer. The session still spends busy observations and losers.
    const eligible = KEY_LIST.filter(entry => {
      const { keys, where } = entry
      if (keys === '⌘G' || keys === '⇧S' || keys === '{  }') return false
      if (where === 'anywhere' || where === 'when no dialog is open' || where === 'when no overlay owns the keyboard' || where.startsWith('outside ')) return true
      if (where === 'the canvas, on a drawing') return on('canvas') && c.canvas?.kind === 'drawing' && c.canvas.open
      if (where === 'the canvas') return on('canvas') && c.canvas?.open
      if (where.startsWith('Work')) return on('work') && !where.includes('finished change')
      if (where === 'a review' || where === 'a review, outside the proof') return on('review')
      if (where === 'a proof run') return on('proof')
      if (where === "an agent's page") return on('agent')
      if (where === "an agent's screen and hobkin's mind") return on('agent', 'mind')
      return where === 'the message input' || where === 'a text field on macOS' || where === "the message input, or an agent's message box"
    })
    // Prefer the focus shortcut, then keys for the current feature over general shortcuts.
    const priority = ({ keys, where }: typeof eligible[number]) => keys === '⌘L' ? 2 :
      where.startsWith('a review') || where.startsWith('a proof') || where.startsWith('Work') || where.startsWith('the canvas') ? 1 : 0
    eligible.sort((a, b) => priority(b) - priority(a))
    for (const entry of eligible) add(shortcutLesson(entry), `screen:${c.screen}`)
  }
  const dream = c.reports?.slice(0, 30).find(r => ['daily/dream', 'dream'].includes(r.scheduleId ?? '') && r.outcome === 'completed')
  const id = dream && /^Discovery: ([a-z][a-z-]{0,48})\s*$/m.exec(dream.body)?.[1]
  if (!id) return found
  return [...found.filter(o => o.lesson === id).map(o => ({ ...o, dream: true as const })), ...found.filter(o => o.lesson !== id)]
}

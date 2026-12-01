import { Files } from 'lucide-react'
import { useState } from 'react'
import { FoldRow, LineCounts } from '@/features/agent-activity/StepView.tsx'
import { familyOf, pathOf, stepsOf } from '../agent-activity/steps.ts'
import { placesOf } from '../agent-activity/change-parts.ts'
import type { TurnActivity } from './conversation.ts'
import type { ActivityEntry } from '#shared/protocol/activity.ts'
import type { HobkinTurn } from '#shared/protocol/hobkins.ts'

const labels = { pr: 'Open a Pull Request', push: 'Commit and push' } as const
type Action = keyof typeof labels
const statusLabels = { added: 'Added', modified: 'Modified', deleted: 'Deleted', renamed: 'Renamed' } as const
interface Counts { added: number; removed: number }
interface ChangedFile {
  path: string
  status: string | null
  from: string | null
  lines: Counts | 'binary' | null
}

const count = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0

function fileDetails(path: string, value: unknown): ChangedFile {
  const fields = typeof value === 'object' && value !== null ? value as Record<string, unknown> : {}
  const { status, added, removed } = fields
  const label = typeof status === 'string' && Object.hasOwn(statusLabels, status) ? statusLabels[status as keyof typeof statusLabels] : null
  const from = status === 'renamed' && typeof fields.from === 'string' ? fields.from : null
  const lines = fields.binary === true ? 'binary' : count(added) && count(removed) ? { added, removed } : null
  return { path, status: label, from, lines }
}

interface Summary {
  text: string
  project: string
  branch: string
  action: Action | 'local'
  files: ChangedFile[]
}

/** The final, task-scoped manifest from the durable agent. Never interpret a filename or other reply text as a command. */
export function taskFilesOf(reply: string): Summary | null {
  const marker = /^```hobkin-files\r?$/gm
  const footer = [...reply.matchAll(marker)].at(-1)
  if (!footer) return null
  const block = reply.slice(footer.index + footer[0].length).trimEnd()
  if (!block.endsWith('\n```')) return null
  try {
    const { project, branch, action, files, stats } = JSON.parse(block.slice(0, -4))
    if (typeof project !== 'string' || !project.trim() || typeof branch !== 'string' || !branch.trim()) return null
    if (action !== 'pr' && action !== 'push' && action !== 'local') return null
    if (!Array.isArray(files) || !files.length || !files.every(path => typeof path === 'string' && path.trim() && !path.startsWith('/') && !path.split('/').includes('..'))) return null
    const changes = [...new Set<string>(files)].map(path => fileDetails(path, stats && Object.hasOwn(stats, path) ? stats[path] : null))
    return { text: reply.slice(0, footer.index).trimEnd(), project, branch, action, files: changes }
  } catch {
    return null
  }
}

type FileTurn = Pick<HobkinTurn, 'reply' | 'asked' | 'n' | 'run'>

/** Old replies list paths only. Use the same completed edits and diff counts as the activity row, never today's checkout. */
export function taskFilesForTurn(turn: FileTurn, turns: readonly FileTurn[], finished: Readonly<Record<string, TurnActivity>>) {
  const summary = taskFilesOf(turn.reply ?? '')
  if (!summary || summary.files.every(file => file.lines !== null)) return summary

  let activity = finished[turn.run]
  if (!activity?.entries.some(entry => familyOf(entry.name) === 'change') && /^(?:commit(?: and push)?|push|open a pull request)[.!]?$/i.test(turn.asked.trim())) {
    const previous = turns.find(other => other.n === turn.n - 1)
    const prior = taskFilesOf(previous?.reply ?? '')
    if (previous && prior?.project === summary.project && prior.branch === summary.branch) {
      activity = finished[previous.run]
      for (const file of summary.files) file.lines ??= prior.files.find(other => other.path === file.path)?.lines ?? null
    }
  }
  if (!activity) return summary

  const byPath = new Map<string, ActivityEntry[]>()
  for (const entry of activity.entries) {
    if (entry.kind !== 'tool' || entry.state !== 'completed' || familyOf(entry.name) !== 'change') continue
    const path = pathOf(entry, activity.cwd)
    const edits = byPath.get(path)
    if (edits) edits.push(entry)
    else byPath.set(path, [entry])
  }
  for (const file of summary.files) {
    if (file.lines !== null) continue
    const matches = [...byPath.keys()].filter(path => path === file.path || `/${path}`.endsWith(`/${summary.project}/${file.path}`))
    if (matches.length !== 1) continue
    const [step] = stepsOf(byPath.get(matches[0]!)!, { ended: true, cwd: activity.cwd })
    if (step?.kind !== 'change') continue
    const places = placesOf(step.change)
    if (places.length) file.lines = places.reduce((sum, p) => ({ added: sum.added + p.additions, removed: sum.removed + p.deletions }), { added: 0, removed: 0 })
  }
  return summary
}

export function TaskFiles({ summary, current, request }: { summary: Summary; current: boolean; request: (action: Action) => Promise<void> }) {
  const [open, setOpen] = useState(false)
  const [sent, setSent] = useState(false)
  const [error, setError] = useState('')
  const { project, branch, action, files } = summary
  const measured = files.flatMap(({ lines }) => lines && lines !== 'binary' ? [lines] : [])
  const incomplete = files.some(file => file.lines === null)
  const totals = measured.reduce((sum, lines) => ({ added: sum.added + lines.added, removed: sum.removed + lines.removed }), { added: 0, removed: 0 })

  async function send(action: Action) {
    setSent(true)
    setError('')
    try {
      await request(action)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
      setSent(false)
    }
  }
  return (
    <section aria-label="Task changes" className="my-2">
      <div className="aa-glow -mx-2.5 flex flex-col gap-1.5 rounded-xl bg-[color-mix(in_oklab,var(--hb-code)_4%,transparent)] px-2.5 [--aa-glow:var(--hb-code)]">
        <FoldRow icon={Files} open={open} onToggle={() => setOpen(!open)}>
          <span className="shrink-0 font-medium">{`${files.length} ${files.length === 1 ? 'file' : 'files'} changed`}</span>
          {measured.length ? <><LineCounts {...totals} />{incomplete && ' (partial)'}</> : null}
          <span className="min-w-0 truncate text-[12px] text-muted-foreground">· {project} · {branch}</span>
        </FoldRow>
        <div hidden={!open} className="pb-2.5 pl-[22px]">
          {!measured.length && <p className="text-xs text-muted-foreground">{incomplete ? 'Line counts unavailable' : 'Binary files'}</p>}
          <ul className="max-h-72 overflow-auto font-mono text-xs">
            {files.map(({ path, status, from, lines }) => (
              <li key={path} className="flex items-baseline gap-2 border-t border-border py-1.5">
                {status && <span className="w-16 shrink-0 font-sans text-muted-foreground">{status}</span>}
                <span className="min-w-0 break-all">{from && `${from} → `}{path}</span>
                {lines === 'binary' ? <span>Binary</span> : lines ? <LineCounts {...lines} /> : <span title="Line counts unavailable">—</span>}
              </li>
            ))}
          </ul>
        </div>
      </div>
      {current && action !== 'local' ? (
        <button type="button" disabled={sent} onClick={() => void send(action)} className="mt-2 rounded-md border border-border px-2 py-1 hover:bg-secondary disabled:opacity-50">
          {labels[action]}
        </button>
      ) : null}
      {error ? <p role="alert" className="text-bad-fg">{error}</p> : null}
    </section>
  )
}

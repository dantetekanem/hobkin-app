import { Files } from 'lucide-react'
import { useState } from 'react'
import { MessageText } from '@/features/chat/markdown.ts'
import { ACTIVITY_FRAME, FoldRow, LineCounts, TRANSCRIPT_PROSE } from '@/features/agent-activity/StepView.tsx'
import { familyOf, pathOf, stepsOf } from '../agent-activity/steps.ts'
import { placesOf } from '../agent-activity/change-parts.ts'
import type { TurnActivity } from './conversation.ts'
import type { ActivityEntry } from '#shared/protocol/activity.ts'
import type { HobkinTurn } from '#shared/protocol/hobkins.ts'

const labels = { pr: 'Open a Pull Request', 'update-pr': 'Update Pull Request', push: 'Commit and push' } as const
const answers = ['Yes, go ahead', 'No, let’s rethink'] as const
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
    if (action !== 'pr' && action !== 'update-pr' && action !== 'push' && action !== 'local') return null
    // Local manifests are display-only and may include edits outside the project root.
    // Shipping actions still reject traversal so the project boundary remains intact.
    const safePath = (path: unknown): path is string => typeof path === 'string' && !!path.trim() && !path.startsWith('/') && !path.includes('\\') && !/^[a-zA-Z]:/.test(path) && (action === 'local' || !path.split('/').includes('..'))
    if (!Array.isArray(files) || !files.length || !files.every(safePath)) return null
    const changes = [...new Set<string>(files)].map(path => fileDetails(path, stats && Object.hasOwn(stats, path) ? stats[path] : null))
    return { text: reply.slice(0, footer.index).trimEnd(), project, branch, action, files: changes }
  } catch {
    return null
  }
}

type FileTurn = Pick<HobkinTurn, 'reply' | 'asked' | 'n' | 'run'>

/** Old replies list paths only. Use the same completed edits and diff counts as the activity row, never today's checkout. */
export function taskFilesForTurn(turn: FileTurn, finished: Readonly<Record<string, TurnActivity>>) {
  const summary = taskFilesOf(turn.reply ?? '')
  if (!summary) return null
  // Earlier agents attached the same manifest to shipping receipts. Keep the reply text but not a second card.
  const shippingOnly = /^(?:commit(?: and push)?|push|open a pull request|update pull request)(?:[.!]?$| for only the task edits in the Files changed summary of turn \d+\.)/i
  if (shippingOnly.test(turn.asked.trim())) return { ...summary, files: [] }

  const activity = finished[turn.run]
  if (!activity || summary.files.every(file => file.lines !== null)) return summary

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

/** An activity reply can outlive its turn. Only the finished answer owns a shipping action. */
export function renderTaskFilesReply(text: string) {
  const summary = taskFilesOf(text)
  if (!summary) return null
  return <>
    <div className={TRANSCRIPT_PROSE}><MessageText text={summary.text} role="assistant" /></div>
    <TaskFiles summary={summary} />
  </>
}

export function ReplyActions({ reply, action, request }: { reply: string; action?: Summary['action']; request: (text: string, shipping: boolean) => Promise<void> }) {
  const [sent, setSent] = useState(false)
  const [error, setError] = useState('')
  // Look only at the closing sentence. Earlier questions, quotations and code examples are not offers.
  const question = reply.trimEnd().split(/\n|(?<=[.!?])\s+/).at(-1)?.replace(/[*_]/g, '').trim() ?? ''
  const confirm = /^(?:shall I|should (?:I|we)|would you like me to|(?:do you )?want me to|may I|can I|ready to|go ahead|proceed|continue|commit|push|open|update|apply|merge|deploy|ship)\b[^?]*\?$/i.test(question) && !/\bor\b/i.test(question)
  const options = confirm ? answers : action && action !== 'local' ? [labels[action]] : []
  if (!options.length) return null

  async function send(text: string) {
    setSent(true)
    setError('')
    try {
      await request(text, !confirm)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
      setSent(false)
    }
  }
  return <div className="mt-2 flex flex-wrap gap-2">
    {options.map(text => <button type="button" key={text} disabled={sent} data-chat-inline-offer onClick={() => void send(text)} className="rounded-md border border-border px-2 py-1 hover:bg-secondary disabled:opacity-50">{text}</button>)}
    {error ? <p role="alert" className="text-bad-fg">{error}</p> : null}
  </div>
}

export function TaskFiles({ summary }: { summary: Summary }) {
  const [open, setOpen] = useState(false)
  const { project, branch, files } = summary
  const measured = files.flatMap(({ lines }) => lines && lines !== 'binary' ? [lines] : [])
  const incomplete = files.some(file => file.lines === null)
  const totals = measured.reduce((sum, lines) => ({ added: sum.added + lines.added, removed: sum.removed + lines.removed }), { added: 0, removed: 0 })
  return (
    <section aria-label="Task changes" className="mt-6 mb-2">
      <div className={`${ACTIVITY_FRAME} flex flex-col gap-1.5`}>
        <FoldRow inFrame icon={Files} open={open} onToggle={() => setOpen(!open)}>
          <span className="shrink-0 font-medium">{`${files.length} ${files.length === 1 ? 'file' : 'files'} changed`}</span>
          {measured.length ? <><LineCounts {...totals} />{incomplete && ' (partial)'}</> : null}
          <span className="min-w-0 truncate text-[12px] text-muted-foreground">· {project} · {branch}</span>
        </FoldRow>
        <div hidden={!open} className="pr-2.5 pb-2.5 pl-[32px]">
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
    </section>
  )
}

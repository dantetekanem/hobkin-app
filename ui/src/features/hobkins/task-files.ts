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

export interface Summary {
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


export function replyOffers(reply: string, action?: Summary['action']) {
  // Look only at the closing sentence. Earlier questions, quotations and code examples are not offers.
  const question = reply.trimEnd().split(/\n|(?<=[.!?])\s+/).at(-1)?.replace(/[*_]/g, '').trim() ?? ''
  const confirm = /^(?:shall I|should (?:I|we)|would you like me to|(?:do you )?want me to|may I|can I|ready to|go ahead|proceed|continue|commit|push|open|update|apply|merge|deploy|ship)\b[^?]*\?$/i.test(question) && !/\bor\b/i.test(question)
  const options = confirm ? answers : action && action !== 'local' ? [labels[action]] : []
  return { options, shipping: !confirm }
}

/** The reply button’s exact request. A shipping offer is not direct Git authority. */
export function replyRequestText(words: string, shipping: boolean, turn: number) {
  return shipping ? `${words} for only the task edits in the Files changed summary of turn ${turn}. Verify the project, branch, remote, and exact edits still match that task. Exclude unrelated staged and unstaged changes and outgoing commits. If you cannot isolate them, stop. Do not force-push, merge, or deploy.${words === 'Update Pull Request' ? ' Update only the existing pull request; do not open another.' : ''}` : words
}

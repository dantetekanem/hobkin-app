import type { FinishedChange, WorkState } from './work.ts'
import { sha256 } from '../review/sha256.ts'

/** Version of the exact Work row, not a grant to perform any action. The native wire overlays
 * fresh host evidence onto PRs for Home alone, so that Home eligibility flag is not Work identity.
 * Keep the rest of the row (including nativeIdentity and choices), sorting keys for JSON transport. */
export function finishedActionRowVersion(change: FinishedChange): string {
  const workRow = change.pr ? { ...change, homeActionable: undefined } : change
  return sha256(JSON.stringify(workRow, (_key, value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]))
  }))
}

const menuIds = {
  merge: 'merge', 'merge-pr': 'mergePr', 'refresh-merge': 'refreshMerge', 'review-again': 'review',
  rebase: 'rebase', done: 'done', decline: 'decline', 'close-without-merge': 'done', reply: 'reply', 'ask-changes': 'reply',
} as const
export type FinishedMenuVerb = keyof typeof menuIds
export function finishedMenuId(verb: string): string | undefined {
  return Object.hasOwn(menuIds, verb) ? menuIds[verb as FinishedMenuVerb] : undefined
}

/** Resolve only a uniquely offered row verb. The mounted menu independently verifies the option. */
export function finishedActionSelection(work: WorkState, project: string, key: string, head: string, verb: string): string | undefined {
  const rows = work.finished.flatMap(group => group.changes).filter(row => row.key === key)
  const row = rows[0]
  if (rows.length !== 1 || !row || row.slug !== project || row.head !== head || work.projects.filter(p => p.slug === project).length !== 1) return
  const id = finishedMenuId(verb)
  if (!id) return
  if (id === 'reply' ? Boolean(row.left) !== (verb === 'reply') : row.choices.filter(choice => choice.value === id).length !== 1) return
  return finishedActionRowVersion(row)
}

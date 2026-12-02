import type { Note, NoteTarget } from './notes.ts'
import type { Review } from './types.ts'

export const HANDOFF_LIMIT = 256 * 1024
export type HandoffNote = Pick<Note, 'id' | 'step' | 'target' | 'intent' | 'text'>
export interface ReviewHandoff {
  version: 1
  title: string
  head: string
  snapshot: string
  summary: string
  notes: HandoffNote[]
  handoff: string
}

const object = (value: unknown, keys: string[]): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) && Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key))
const text = (value: unknown): value is string => typeof value === 'string'
const id = (value: unknown): value is string => text(value) && value.length > 0 && value.length <= 512
const line = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0

function target(value: unknown): value is NoteTarget {
  if (object(value, ['kind'])) return value.kind === 'step'
  if (object(value, ['kind', 'node'])) return value.kind === 'node' && id(value.node)
  if (object(value, ['kind', 'wire'])) return value.kind === 'wire' && id(value.wire)
  return object(value, ['kind', 'fileId', 'side', 'startLine', 'endLine', 'hash']) && value.kind === 'lines' && id(value.fileId) &&
    (value.side === 'added' || value.side === 'deleted') && line(value.startLine) && line(value.endLine) && value.endLine >= value.startLine && id(value.hash)
}

function note(value: unknown): value is HandoffNote {
  return object(value, ['id', 'step', 'target', 'intent', 'text']) && id(value.id) && id(value.step) && target(value.target) &&
    (value.intent === 'comment' || value.intent === 'question') && text(value.text)
}

/** Only the explicit portable fields cross the account boundary. Imported notes never enter the local note log. */
export function readHandoff(json: string): ReviewHandoff {
  if (new TextEncoder().encode(json).length > HANDOFF_LIMIT) throw new Error('Handoff is too large.')
  const value: unknown = JSON.parse(json)
  if (!object(value, ['version', 'title', 'head', 'snapshot', 'summary', 'notes', 'handoff']) || value.version !== 1 ||
      !text(value.title) || !id(value.head) || !id(value.snapshot) || !text(value.summary) || !text(value.handoff) ||
      !Array.isArray(value.notes) || !value.notes.every(note) || new Set(value.notes.map((entry) => entry.id)).size !== value.notes.length) {
    throw new Error('Invalid review handoff.')
  }
  return {
    version: 1,
    title: value.title,
    head: value.head,
    snapshot: value.snapshot,
    summary: value.summary,
    notes: value.notes,
    handoff: value.handoff,
  }
}

export function createHandoff(review: Review, notes: readonly Note[], selected: ReadonlySet<string>, handoff: string): ReviewHandoff {
  const bundle: ReviewHandoff = {
    version: 1, title: review.change.title, head: review.change.head, snapshot: review.snapshot, summary: review.summary,
    notes: notes.filter((entry) => selected.has(entry.id)).map(({ id, step, target, intent, text }) => ({ id, step, target, intent, text })),
    handoff,
  }
  return readHandoff(JSON.stringify(bundle))
}

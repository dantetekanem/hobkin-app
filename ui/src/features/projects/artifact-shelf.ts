import { diffLines } from 'diff'
import { Type, type Static } from 'typebox'
import { Check } from 'typebox/value'
import { scrubText } from '#shared/integrations/redact.ts'
import type { WorkProject } from '#shared/protocol/work.ts'
import { isTable, type Table } from './tables.ts'

// No filesystem operation accepts these references. The existing general viewer follows links,
// so even an apparently relative filename isn't permission to load or launch it.
export function webAddress(value: string): string | null {
  if (!/^https:\/\/[^/]/.test(value) || value.length > 2048 || /[\s\\?#@\x00-\x1f\x7f]|%[01][0-9a-f]|%7f/i.test(value)) return null
  try {
    const url = new URL(value)
    const decoded = decodeURIComponent(url.href)
    return url.username || url.password || scrubText(decoded) !== decoded ? null : url.href
  } catch { return null }
}

export function validLocation(value: string) {
  if (value.startsWith('https://')) return !!webAddress(value)
  return !!value && value.length <= 1024 && !/[~:\\?#%\x00-\x1f\x7f]/.test(value) && scrubText(value) === value
    && value.split('/').every(part => !!part.trim() && part === part.trim() && !part.startsWith('.')
      && !/^(?:id_(?:rsa|ed25519|ecdsa)|secrets?|credentials?|passwords?|private[-_]key)(?:\.|$)|\.(?:pem|key|p12|pfx|keychain|kdbx)$/i.test(part))
}

export function fileKind(path: string) {
  if (path.startsWith('https://')) return 'Link'
  if (!path || /\.(md|markdown|txt|rtf|pdf|docx?|odt)$/i.test(path)) return 'Document'
  if (/\.(mov|mp4|m4v|webm|mkv)$/i.test(path)) return 'Video'
  if (/\.(wav|flac|mp3|m4a|ogg|aiff)$/i.test(path)) return 'Audio'
  if (/\.(glb|gltf|fbx|obj|blend|usdz?|stl)$/i.test(path)) return '3D'
  if (/\.(csv|tsv|parquet|jsonl|xlsx?)$/i.test(path)) return 'Dataset'
  if (/\.(mmd|mermaid|drawio|dot|puml)$/i.test(path)) return 'Diagram'
  if (/\.(png|webp|avif|bmp|jpe?g|gif|svg)$/i.test(path)) return 'Image'
  if (/\.(zip|tar|tgz|gz|dmg|ipa|app|apk|pkg|exe)$/i.test(path)) return 'Build'
  if (/\.(patch|diff)$/i.test(path)) return 'Patch'
  if (/\.(tla|spec)$/i.test(path)) return 'Spec'
  return 'File'
}

const short = Type.String({ minLength: 1, maxLength: 2048 })
const edition = Type.Object({
  title: short, at: short, location: Type.String({ maxLength: 2048 }), label: Type.String({ maxLength: 100 }),
  body: Type.String({ maxLength: 32000 }), reviewed: Type.Boolean(),
}, { additionalProperties: false })
const local = Type.Object({ id: short, editions: Type.Array(edition, { minItems: 1 }) }, { additionalProperties: false })
const note = Type.Object({ id: short, version: short, text: Type.String({ minLength: 1, maxLength: 4000 }), at: short }, { additionalProperties: false })
const stored = Type.Object({ items: Type.Array(local), tables: Type.Array(Type.Unknown()), notes: Type.Array(note) }, { additionalProperties: false })
export type Edition = Static<typeof edition>
export type LocalArtifact = Static<typeof local>
export type Shelf = { items: LocalArtifact[]; tables: Table[]; notes: Static<typeof note>[] }
export const emptyShelf = (): Shelf => ({ items: [], tables: [], notes: [] })
export const noteKey = (row: { id: string; version: string }) => JSON.stringify([row.id, row.version])

/** Compare the recorded text, never file bytes. Bound the cost of unrelated long documents. */
export function editionChanges(editions: Edition[]): string | null {
  const before = editions.at(-2), after = editions.at(-1)
  if (!before || !after) return null
  const lines = (e: Edition) => `${e.title}\n${e.location}\n${e.label}\n\n${e.body}`
  const changes = diffLines(lines(before), lines(after), { maxEditLength: 400 })
  if (!changes) return 'Too many changes to compare here. Read the previous version below.'
  return changes.filter(c => c.added || c.removed).flatMap(c => c.value.replace(/\n$/, '').split('\n').map(line => `${c.added ? '+' : '-'} ${line}`)).join('\n')
}

// Separate from both the legacy studio's shelf and Work itself. Pause and display-name changes
// don't fork a shelf. A missing checkout never aliases one with an established path.
export function shelfKey(home: string, project: WorkProject, root: string | null) {
  return `hobkin.projects.artifacts.v1:${JSON.stringify([home, project.slug, project.kind ?? 'code', root, root ? null : project.repo ?? null])}`
}

function isShelf(value: unknown): value is Shelf {
  if (!Check(stored, value) || !value.tables.every(isTable)) return false
  return new Set(value.items.map(i => i.id)).size === value.items.length
    && new Set(value.tables.map(t => t.id)).size === value.tables.length
    && new Set(value.notes.map(noteKey)).size === value.notes.length
    && value.items.every(i => i.editions.every(e => (!e.location || validLocation(e.location)) && (e.location || e.body.trim())))
}

type StoragePort = Pick<Storage, 'getItem' | 'setItem'>
interface Saved { shelf: Shelf; raw: string | null; problem: string }

export function readArtifacts(storage: StoragePort, key: string): Saved {
  try {
    const raw = storage.getItem(key)
    const shelf: unknown = raw === null ? emptyShelf() : JSON.parse(raw)
    if (isShelf(shelf)) return { raw, shelf, problem: '' }
  } catch { /* Leave unrecognized or inaccessible data untouched. */ }
  return { raw: null, shelf: emptyShelf(), problem: 'Couldn’t read local artifacts. Changes here will be temporary.' }
}

export function saveArtifacts(storage: StoragePort, key: string, before: Saved, shelf: Shelf): Saved {
  if (before.problem) return { ...before, shelf }
  try {
    if (storage.getItem(key) !== before.raw) return { ...before, shelf, problem: 'Local artifacts changed elsewhere. Edits here are temporary. Reopen Projects to see the saved copy.' }
    if (!isShelf(shelf)) return { ...before, shelf, problem: 'This entry could not be saved safely. These edits are temporary.' }
    const raw = JSON.stringify(shelf)
    storage.setItem(key, raw)
    return { raw, shelf, problem: '' }
  } catch {
    return { ...before, shelf, problem: 'Local storage is unavailable or full. Edits will be lost when you leave this project.' }
  }
}

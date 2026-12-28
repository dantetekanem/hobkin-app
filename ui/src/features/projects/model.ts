import { Type, type Static } from 'typebox'
import { Check } from 'typebox/value'
import { isTable, type Table } from './tables.ts'

// A take versions the project's own words and references, not the bytes of a file on disk.
const text = Type.String()
const id = Type.String({ minLength: 1 })
const fraction = Type.Number({ minimum: 0, maximum: 1 })
const comment = Type.Object({ text: id, pin: Type.Optional(Type.Object({ x: fraction, y: fraction })) })
const takeFields = {
  title: id, body: text, path: text, at: Type.Number(), comments: Type.Array(comment), stamp: Type.Optional(Type.String({ pattern: '^[a-f0-9]{64}$' })),
  decision: Type.Union([Type.Literal('open'), Type.Literal('keep'), Type.Literal('revise')]),
}
const take = Type.Object(takeFields)
const item = Type.Object({
  ...takeFields, id, previous: Type.Array(take),
  kind: Type.Union([Type.Literal('Art'), Type.Literal('Note'), Type.Literal('File')]),
  position: Type.Optional(Type.Object({ x: Type.Number(), y: Type.Number() })),
})
const project = Type.Object({
  id, name: id, root: id, scope: text, items: Type.Array(item), board: Type.Array(id),
  links: Type.Array(Type.Object({ from: id, to: id })), agents: Type.Array(id), work: text,
  tables: Type.Array(Type.Unknown()),
})
export type Take = Static<typeof take>
export type Item = Static<typeof item>
export type Project = Omit<Static<typeof project>, 'tables'> & { tables: Table[] }
export type Draft = Pick<Take, 'title' | 'body' | 'path'>
export type Pin = NonNullable<Take['comments'][number]['pin']>

export function blankProject(id: string, name: string, root: string, scope: string): Project {
  return { id, name, root, scope, items: [], board: [], links: [], tables: [], agents: [], work: '' }
}

export function makeItem(id: string, kind: Item['kind'], { title, path, body }: Draft, at: number): Item {
  return { id, kind, title, path, body, at, comments: [], decision: 'open', previous: [] }
}

export function currentTake({ title, path, body, at, comments, decision, stamp }: Item): Take {
  return { title, path, body, at, comments, decision, ...(stamp && { stamp }) }
}

export function newTake(item: Item, draft: Draft, at: number): Item {
  return { ...makeItem(item.id, item.kind, draft, at), ...(item.position && { position: item.position }), previous: [...item.previous, currentTake(item)] }
}

export function review(item: Item, choice: 'keep' | 'revise'): Item {
  return { ...item, decision: item.decision === choice ? 'open' : choice }
}

/** Bind feedback to the material actually on the stage. Never fetch the path a second time for a digest. */
export async function fingerprint(content: string, image: boolean): Promise<string> {
  const bytes = image ? imageBytes(content) : new TextEncoder().encode(content)
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  return Array.from(hash, b => b.toString(16).padStart(2, '0')).join('')
}

function imageBytes(dataUrl: string) {
  const source = atob(dataUrl.slice(dataUrl.indexOf(',') + 1))
  const bytes = new Uint8Array(source.length)
  for (let i = 0; i < source.length; i++) bytes[i] = source.charCodeAt(i)
  return bytes
}

export function sourceStatus(item: Item, stamp: string | undefined) {
  if (item.kind === 'Note') return 'current'
  if (!stamp) return 'waiting'
  return item.stamp && stamp !== item.stamp ? 'changed' : 'current'
}

// The scope is a filing convention, not a sandbox. The existing viewer follows filesystem links.
function relative(path: string): boolean {
  return !path.startsWith('~/') && !/[\0\r\n]/.test(path) && path.split('/').every(part => part && !part.startsWith('.'))
}

export function validFolder(root: string, scope: string): boolean {
  return /^(?:~?\/)\S/.test(root) && relative(root.slice(root.indexOf('/') + 1)) && (!scope || relative(scope))
}

export const folderOf = ({ root, scope }: Project) => scope ? `${root}/${scope}` : root
export const inFolder = (path: string, folder: string) => path === folder || path.startsWith(`${folder}/`)
export const itemPath = (p: Project, path: string) => validFolder(p.root, p.scope) && relative(path) ? `${folderOf(p)}/${path}` : null

export const imageName = (path: string) => /\.(?:png|webp|avif|bmp|jpe?g|gif|svg)$/i.test(path)

/** Finder's Copy as Pathname gives one absolute path per line. Store only paths relative to this scope. */
export function materialPaths(project: Project, pasted: string, resolved?: string) {
  const prefixes = [folderOf(project), resolved].filter(Boolean).map(dir => `${dir}/`)
  const known = new Set(project.items.map(i => i.path))
  const paths: string[] = []
  let skipped = 0
  for (const line of pasted.split(/\r?\n/)) {
    const value = line.trim()
    if (!value) continue
    const prefix = prefixes.find(p => value.startsWith(p))
    const path = prefix ? value.slice(prefix.length) : value
    if (!relative(path) || known.has(path)) { skipped++; continue }
    paths.push(path)
    known.add(path)
  }
  return { paths, skipped }
}

export function boardMove(board: string[], id: string, by: number): string[] {
  const index = board.indexOf(id)
  const to = index + by
  if (index < 0 || to < 0 || to >= board.length) return board
  const copy = board.slice()
  copy.splice(index, 1)
  copy.splice(to, 0, id)
  return copy
}

export function related(p: Project, id: string): Item[] {
  const ids = new Set(p.links.flatMap(({ from, to }) => from === id ? [to] : to === id ? [from] : []))
  return p.items.filter(item => ids.has(item.id))
}

export function addLink(p: Project, from: string, to: string): Project {
  if (from === to || ![from, to].every(id => p.items.some(item => item.id === id))) return p
  if (related(p, from).some(item => item.id === to)) return p
  return { ...p, links: [...p.links, { from, to }] }
}

export function handoff(p: Project, item: Item): string {
  const ref = (i: Item) => [i.title, itemPath(p, i.path)].filter(Boolean).join(' · ')
  return [
    `Project: ${p.name} (${folderOf(p)})`, `${ref(item)} · Take ${item.previous.length + 1} · ${item.decision}`,
    item.stamp && `Feedback applies only to this SHA-256: ${item.stamp}`, item.body, ...item.comments.map(({ text, pin }) => `${pin ? `At ${Math.round(pin.x * 100)}%, ${Math.round(pin.y * 100)}%` : 'Comment'}: ${text}`),
    ...related(p, item.id).map(i => `Related: ${ref(i)}`),
  ].filter(Boolean).join('\n')
}

export function decisionPacket(p: Project) {
  return {
    project: p.id, name: p.name, folder: folderOf(p),
    decisions: p.items.filter(i => i.decision !== 'open' || i.comments.length).map(i => ({
      id: i.id, title: i.title, take: i.previous.length + 1, path: i.path, sha256: i.stamp,
      decision: i.decision, comments: i.comments,
    })),
  }
}

function validProject(value: unknown): value is Project {
  if (!Check(project, value) || !validFolder(value.root, value.scope) || !value.tables.every(isTable)) return false
  const ids = new Set(value.items.map(i => i.id))
  return ids.size === value.items.length && new Set(value.board).size === value.board.length && value.board.every(id => ids.has(id))
    && value.items.every(i => [i, ...i.previous].every(t => !t.path || relative(t.path)))
    && value.links.every(({ from, to }) => from !== to && ids.has(from) && ids.has(to))
}

export function decodeProjects(raw: string): Project[] {
  const data: unknown = JSON.parse(raw)
  if (!Array.isArray(data) || !data.length || !data.every(validProject) || data.length !== new Set(data.map(p => p.id)).size) {
    throw new Error('Unrecognized Projects data')
  }
  return data
}

/** The local HEAD journal is not a branch log. Show only locally recorded commits, never the author field. */
export function localCommits(journal: string) {
  return journal.split('\n').reverse().flatMap(line => {
    const match = /^[a-f\d]{40,64} ([a-f\d]{40,64}) [^\t]* (\d{9,11}) [+-]\d{4}\tcommit(?: \([^)]+\))?: (.+)$/.exec(line)
    return match ? [{ id: match[1]!.slice(0, 8), at: Number(match[2]) * 1000, title: match[3]! }] : []
  }).slice(0, 40)
}

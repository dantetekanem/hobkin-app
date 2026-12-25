import type { PreparedTurn } from '#host/integration-contract.ts'
import { lstat, realpath } from 'node:fs/promises'
import { isAbsolute, join, posix } from 'node:path'
import { Type, type Static } from 'typebox'
import { Check, Errors } from 'typebox/value'
import { object } from './protocol.ts'
import { projectFolder, readRegular, textFile } from './sources/files.ts'
import { mark, privateField, privatePath, privateTable, withheldIn, withhold, withholdJson } from './sources/privacy.ts'
import { ask } from './sources/ssh.ts'

/** Evidence the owner granted to one room: complete project files and reference rows, and one whole record per id. */
export interface Sources {
  reference: string
  records: { id: string; text: string }[]
  origin: string
  prepared?: PreparedTurn[]
  /** Already redacted, captured once; never discover or reopen files during a prepared discussion. */
  references?: ReadonlyMap<string, string[]>
}

const LONGEST_GRANT = 24 * 60 * 60_000
const LONGEST_READ = 45_000
// Of the answer, and again of everything handed to the room.
const MOST_BYTES = 2 * 1024 * 1024
const MOST_ROWS = 5000

const name = Type.String({ pattern: '^[A-Za-z][A-Za-z0-9_]{0,62}$' })
const columns = Type.Array(name, { minItems: 1, maxItems: 32, uniqueItems: true })
const moment = Type.String({ pattern: '^\\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d(?::\\d\\d(?:\\.\\d{1,3})?)?Z$' })
const agents = Type.Array(Type.String({ pattern: '^[a-f0-9]{8}$' }), { minItems: 3, maxItems: 10, uniqueItems: true })
/** source.json, as sources.md explains it to the owner. A key this version does not know is refused, not ignored. */
const shape = object({
  version: Type.Literal(1),
  project: Type.String(),
  agents,
  prepared: Type.Optional(Type.Array(object({
    id: Type.String({ pattern: '^[a-f0-9]{8}$' }),
    turn: Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
    sha256: Type.String({ pattern: '^[a-f0-9]{64}$' }),
  }), { minItems: 3, maxItems: 10 })),
  issued: moment,
  expires: moment,
  files: Type.Array(Type.String({ minLength: 1, maxLength: 400 }), { maxItems: 40, uniqueItems: true }),
  database: object({
    ssh: Type.String({ pattern: '^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$' }),
    path: Type.String({ maxLength: 1024 }),
    records: object({ table: name, id: name, columns }),
    reference: Type.Optional(Type.Array(object({ table: name, columns, single: Type.Optional(Type.Boolean()) }), { maxItems: 8 })),
  }),
})
type Grant = Static<typeof shape>

const unsafe = 'The evidence grant (source.json) must be one regular JSON file that only you can read and write (mode 0600), in a folder only you can write to.'
const wrong = (field: string) => Error(`The evidence grant (source.json) for this room is not valid: check ${field}. Nothing was read.`)

/** The grant as its owner saved it, or undefined when there is none. */
async function saved(root: string): Promise<string | undefined> {
  try {
    const folder = join(await realpath(root), 'integrations', 'conference-room')
    const file = join(folder, 'source.json')
    // A link that leads nowhere is still something at that name.
    if (!await lstat(file).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error })) return undefined
    const parent = await lstat(folder)
    const { bytes, stat, whole } = await readRegular(file, 64 * 1024)
    const mine = process.getuid?.()
    if (!whole || stat.uid !== mine || parent.uid !== mine || (stat.mode & 0o7777) !== 0o600 || parent.mode & 0o022) throw Error(unsafe)
    return bytes.toString('utf8')
  } catch { throw Error(unsafe) }
}

const relative = (path: string) => posix.normalize(path) === path && !posix.isAbsolute(path) && !path.startsWith('..') && !path.endsWith('/')
const printable = (path: string) => !/[\p{Cc}\\]/u.test(path)

/** The fields a well-formed grant still gets wrong. */
function* mistakes({ files, database, agents, prepared }: Grant) {
  if (prepared) {
    const named = new Set(prepared.map(p => p.id))
    if (prepared.length !== agents.length || !agents.every(id => named.has(id))) yield 'prepared'
  }
  for (const [i, file] of files.entries()) if (!relative(file) || !printable(file) || !textFile.test(file) || privatePath(file)) yield `files.${i}`
  const { path, records, reference = [] } = database
  if (!posix.isAbsolute(path) || posix.normalize(path) !== path || !printable(path) || !/\.(?:db|sqlite3?)$/i.test(path) || privatePath(path)) yield 'database.path'
  const tables = [['database.records', records] as const, ...reference.map((table, i) => [`database.reference.${i}`, table] as const)]
  const seen = new Set<string>()
  for (const [at, { table, columns }] of tables) {
    if (/^sqlite_/i.test(table) || privateTable(table) || seen.has(table)) yield at + '.table'
    if (columns.some(privateField)) yield at + '.columns'
    seen.add(table)
  }
  if (!records.columns.includes(records.id)) yield 'database.records.id'
}

/** The grant for exactly this project and exactly these agents. One for another room is left alone, whatever state it is
 * in. One for this room is right in every field and still running, or the room does not start. */
async function grantFor(project: string, ids: string[], text: string): Promise<Grant | undefined> {
  let data: { project?: unknown; agents?: unknown } | null
  try { data = JSON.parse(text) } catch { throw Error(unsafe) }
  const claimed = data?.project
  if (typeof claimed !== 'string' || !isAbsolute(claimed)) throw wrong('project')
  const [here, there] = await Promise.all([project, claimed].map(path => realpath(path).catch(() => path)))
  if (here !== there) return undefined
  // A link to this project, or another spelling of it, is a mistake to correct and not another project.
  if (there !== claimed) throw wrong('project')
  if (!Check(agents, data?.agents)) throw wrong('agents')
  if (ids.length !== data.agents.length || !data.agents.every(id => ids.includes(id))) return undefined
  if (!Check(shape, data)) {
    const [issue] = Errors(shape, data)
    // Only names this file defines. A key it does not know is not repeated.
    throw wrong(issue?.instancePath.slice(1).replaceAll('/', '.') || 'the names of the grant’s fields')
  }
  const [mistake] = mistakes(data)
  if (mistake) throw wrong(mistake)
  const now = Date.now(), issued = Date.parse(data.issued), expires = Date.parse(data.expires)
  if (!(expires > now)) throw Error('The evidence grant (source.json) for this room has expired. Issue a new one.')
  if (!(issued <= now)) throw Error('The evidence grant (source.json) for this room is not valid yet.')
  if (!(expires - issued <= LONGEST_GRANT)) throw Error('An evidence grant (source.json) can last 24 hours at most.')
  await projectFolder(claimed).catch(() => { throw wrong('project') })
  return data
}

/** Every line of a file, numbered the way the room's library numbers them, so path:line means the same in both. */
async function referenceFile(project: string, file: string) {
  const { bytes, whole } = await readRegular(join(project, file), MOST_BYTES)
  if (!whole) throw Error('Incomplete.')
  const lines = withhold(new TextDecoder('utf-8', { fatal: true }).decode(bytes)).split(/\r?\n/)
  if (lines.at(-1) === '') lines.pop()
  return lines
}

/** The words at path:line of a file in the reference, so a citation of one can be checked. Its lines count from 1 without
 * a gap, and only a line of the same file has the right number in the right place. */
export function referenceLine(reference: string, source: string): string | undefined {
  const [, file = '', number = ''] = /^(.+):(\d+)$/.exec(source) ?? []
  const start = reference.indexOf(`\n${file}\n1: `)
  const line = start < 0 ? undefined : reference.slice(start + file.length + 2).split('\n', Number(number)).at(-1)
  const words = line?.startsWith(number + ': ') ? line.slice(number.length + 2).trim() : ''
  return words === '' || words === mark ? undefined : words.slice(0, 350)
}

/** One limit for everything a room is handed, known for the files before a connection is made. */
function fits(texts: string[]) {
  if (texts.reduce((size, text) => size + Buffer.byteLength(text), 0) > MOST_BYTES) throw Error('The granted evidence is larger than one room allows. Grant fewer files, tables or columns.')
}

const refusals: Record<string, string> = {
  path: 'The evidence database is not a regular file at the granted path. Use its real path, not a link.',
  name: 'A granted table or column has a name this reader does not accept.',
  table: 'A granted table is not an ordinary table of the evidence database.',
  column: 'A granted column is not an ordinary column of its table.',
  value: 'A granted column holds binary data, which is not evidence a room can read.',
  size: 'The granted tables are larger than one read allows. Grant fewer tables or columns.',
  database: 'SQLite could not read the evidence database.',
}
type Cell = string | null

/** Only the tables that were asked for, each row with exactly the columns that were asked for. */
function tablesIn(answer: string, asked: { columns: string[] }[]): Cell[][][] {
  let data: unknown
  try { data = JSON.parse(answer) } catch { /* Not our program's answer. */ }
  if (typeof data === 'string' && Object.hasOwn(refusals, data)) throw Error(refusals[data])
  const right = Array.isArray(data) && data.length === asked.length && data.every((rows, i) => Array.isArray(rows)
    && rows.every(row => Array.isArray(row) && row.length === asked[i].columns.length && row.every(cell => cell === null || typeof cell === 'string')))
  if (!right) throw Error('The evidence host sent an unexpected answer. Nothing from it was used.')
  return data as Cell[][][]
}

/** A row as one JSON object. A column that holds JSON goes in as JSON, so its links and wording are not escaped twice, and
 * no text in it can pass for another column. */
function rowText(columns: string[], row: Cell[]) {
  const values = row.map(cell => {
    if (cell !== null && /^\s*[[{]/.test(cell)) try { return withholdJson(cell) } catch { /* Text that only starts like JSON. */ }
    return JSON.stringify(cell === null ? null : withhold(cell))
  })
  return `{${columns.map((column, i) => `${JSON.stringify(column)}:${values[i]}`).join(',')}}`
}

/**
 * The evidence the owner granted to this room, or undefined when there is no grant for it. Everything else is an error:
 * a room that was promised evidence never starts without it. sources.md has the grant's format. `ssh` is there for tests.
 */
export async function readSources(root: string, project: string, ids: string[], signal: AbortSignal, ssh = '/usr/bin/ssh'): Promise<Sources | undefined> {
  signal.throwIfAborted()
  // A discussion without a project cannot have a grant.
  const text = project ? await saved(root) : undefined
  const grant = text === undefined ? undefined : await grantFor(project, ids, text)
  if (!grant) return undefined
  const { project: folder, files, database } = grant
  const expires = Date.parse(grant.expires)
  const { records, reference = [] } = database

  const references = new Map<string,string[]>()
  const parts = files.length ? ['Complete project files with their line numbers. Cite as path:line.\n'] : []
  for (const [i, file] of files.entries()) {
    signal.throwIfAborted()
    const lines = await referenceFile(folder, file).catch(() => { throw wrong(`files.${i}, which is not a complete, regular text file of this project`) })
    if (grant.prepared) references.set(file, lines)
    parts.push(`\n${file}\n${lines.map((line, i) => `${i + 1}: ${line}\n`).join('')}`)
  }
  fits(parts)

  const asked = [records, ...reference]
  const left = expires - Date.now()
  const answer = await ask(ssh, database.ssh, {
    database: database.path, bytes: MOST_BYTES, rows: MOST_ROWS,
    tables: asked.map(({ table, columns }, i) => ({ name: table, columns, order: i ? columns[0] : records.id })),
  }, left < LONGEST_READ ? { ms: left, words: 'The evidence grant (source.json) expired during the read. Nothing from it was used.' }
    : { ms: LONGEST_READ, words: 'The evidence host took too long to answer.' }, signal)
  const [rows, ...others] = tablesIn(answer, asked)

  const at = records.columns.indexOf(records.id)
  const found = rows.map(row => ({ id: row[at] ?? '', text: rowText(records.columns, row) }))
  if (!found.length) throw Error('The evidence database has no records in the granted table.')
  // The room cites record:id, so an id is unique, made of characters a citation can hold, and not a detail to withhold.
  if (new Set(found.map(({ id }) => id)).size !== found.length || !found.every(({ id }) => /^[\w-](?:[\w.-]{0,126}[\w-])?$/.test(id) && withhold(id) === id)) {
    throw Error('Every record needs its own id of up to 128 letters, digits, dots, dashes and underscores. Check database.records.id in source.json.')
  }
  for (const [i, { table, columns, single }] of reference.entries()) {
    if (single && others[i].length !== 1) throw Error(`A granted table does not have exactly one row, as database.reference.${i}.single in source.json says.`)
    const lines = others[i].map(row => rowText(columns, row))
    if (grant.prepared) references.set('table:' + table, lines)
    parts.push(`\nEvery row of ${table}, granted columns only.\n${lines.map(line => line + '\n').join('')}`)
  }

  const texts = [...parts, ...found.map(record => record.text)]
  fits(texts)
  const hidden = withheldIn(texts)
  const origin = `Owner-granted read of ${asked.map(({ table }) => table).join(', ')}${files.length ? ` and ${files.length} project file${files.length > 1 ? 's' : ''}` : ''}, `
    + `${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC${hidden ? `, ${hidden} private details withheld` : ''}`

  // The owner can take the grant back while all this is under way.
  if (await saved(root) !== text || expires <= Date.now()) throw Error('The evidence grant (source.json) changed or expired during the read. Nothing from it was used.')
  signal.throwIfAborted()
  return { reference: parts.join(''), records: found, origin, ...(grant.prepared ? { prepared: grant.prepared, references } : {}) }
}

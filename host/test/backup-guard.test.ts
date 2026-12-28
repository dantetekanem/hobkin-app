import assert from 'node:assert/strict'
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { paths } from 'hobkin/src/cli/work/store.mjs'
import { homeContents, notHobkins } from '../src/backup.ts'
import { Client, hostFor, temporaryDirectory } from './support.ts'

/**
 * A backup takes only the entries Hobkin and this client write by design at the home's root, in `runtime/` and in a
 * project's folder, and leaves anything else there out as not Hobkin's own. These tests fail when Hobkin or this client
 * writes a name there that the list in `host/src/backup.ts` does not name, so it is decided before a backup drops it.
 */

const HOBKIN = dirname(fileURLToPath(import.meta.resolve('hobkin/package.json')))
const CLIENT = fileURLToPath(new URL('..', import.meta.url))

const sources = (folder: string, ending: RegExp) =>
  readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && ending.test(entry.name))
    .map((entry) => join(entry.parentPath, entry.name))

/** The expressions that stand for the home itself (or its data root, the same folder unless the home was migrated). */
const HOME = /^(?:await\s+)?(?:(?:this\.|value\.|options\.|this\.options\.|admitted\.)?(?:root|home|dataRoot|resolvedRoot)(?:\(\))?|this\.dataRoot\(\)|resolveDataRoot\([^()]*\))$/
/** What the code joins to `home` where `home` is the user's own folder (`homedir()`), not Hobkin's. */
const THE_USERS_OWN = new Set(['.agents', '.bun', '.claude', '.gemini', '.hobkin', '.hobkin-backups', '.hobkin-notes', '.hobkin-reports-updates.md', '.hobkin-schedules.md', '.local', '.npm-global', '.pi', 'Downloads', 'Library'])
/**
 * The files whose `root` and `home` are never Hobkin's home: a compute pool worker has a home of its own, and on a Mac that
 * agents work on they are the copy an agent works in and the folder of that Mac's user.
 */
const NOT_THE_HOME = new Set(['src/cli/pool/worker-home.mjs', 'src/cli/native-mac/agent.mjs', 'src/cli/native-mac/source.mjs'])
/** A project's folder, as Hobkin's work store names it. */
const PROJECT = /^paths\(root, \w+\)\.directory$/
/** The same folder, taken out of what the store gives: `const { directory } = paths(root, slug)`. */
const PROJECT_TAKEN = /\{[^{}]*\bdirectory\b[^{}]*\} = paths\(root, \w+\)/
/** A check's folder, as Hobkin's check and routine-memory modules name it. */
const CHECK = /^(?:checkDirectory|checkDir)\(\s*root\s*,\s*[^)]+\)$/

/** `join(<first argument>, 'a', 'b/c', NAME, …)`: the first argument, and the plain strings and constants that follow it. */
const JOIN = /join\(\s*([^,()]*(?:\([^()]*\))?[^,()]*?)\s*,\s*((?:(?:'[^'\n]*'|[A-Z][A-Z_]+\b)\s*,?\s*)+)/g
/** A constant that holds a name: `const LINKS_FOLDER = 'links'`, or `export const BOARD = join('widgets', 'board.json')`. */
const CONSTANT = /^(export )?const ([A-Z][A-Z_]+) = (?:join\()?((?:'[^'\n]*'(?:, )?)+)\)?;?$/gm

/** The names in a join's plain strings and constants. A constant that `held` does not have keeps its own name, so the test tells it. */
const partsOf = (args: string, held = new Map<string, string[]>()) =>
  [...args.matchAll(/'([^'\n]*)'|([A-Z][A-Z_]+)/g)]
    .flatMap(([, text, constant]) => (constant ? held.get(constant) ?? [constant] : text!.split('/')))
    .filter(Boolean)

/** Each constant in `text` that holds a name, only those other files can import when `exported`. */
const constantsIn = (text: string, exported = false) =>
  [...text.matchAll(CONSTANT)].filter(([, shared]) => shared || !exported).map(([, , name, args]) => [name!, partsOf(args!)] as const)

/** The entry a join names at the root, in `runtime/`, in a project's folder, or in a check's folder, by path in the home; null when it joins onto something else. */
function entryJoined(first: string, parts: string[], projectTaken: boolean): string | null {
  if (PROJECT.test(first) || (projectTaken && first === 'directory')) return `work/app/${parts[0]}`
  if (CHECK.test(first)) return `checks/app/${parts[0]}`
  if (!HOME.test(first) || THE_USERS_OWN.has(parts[0]!)) return null
  if (parts[0] === 'runtime' && parts[1]) return `runtime/${parts[1]}`
  return parts[0]!
}

/** Each entry Hobkin's `src/cli` and this host's `src` join at those levels, with the files that join it. */
function namesTheCodeWrites(): Map<string, Set<string>> {
  const found = new Map<string, Set<string>>()
  const note = (path: string, file: string) => found.set(path, (found.get(path) ?? new Set()).add(file))

  const files = [...sources(join(HOBKIN, 'src/cli'), /\.mjs$/), ...sources(join(CLIENT, 'src'), /\.ts$/)]
    .map((path) => ({ file: relative(path.startsWith(HOBKIN) ? HOBKIN : CLIENT, path), text: readFileSync(path, 'utf8') }))
    .filter(({ file }) => !NOT_THE_HOME.has(file))
  const shared = files.flatMap(({ text }) => constantsIn(text, true))
  for (const { file, text } of files) {
    // A file's own constant is the one it means, over another file's of the same name.
    const held = new Map([...shared, ...constantsIn(text)])
    for (const [, first, args] of text.matchAll(JOIN)) {
      const path = entryJoined(first!.trim(), partsOf(args!, held), PROJECT_TAKEN.test(text))
      if (path) note(path, file)
    }
  }

  // Every path Hobkin's work store gives a project.
  for (const path of Object.values(paths('/home', 'app'))) {
    note(relative('/home', path).split('/').slice(0, 3).join('/'), 'src/cli/work/store.mjs')
  }
  return found
}

test("every name Hobkin and this host write at the home's root, in runtime/ and in a project's folder is Hobkin's own to a backup", () => {
  const found = namesTheCodeWrites()
  // The scan reads what it should: names from both repositories, at all four levels, and held in a constant.
  for (const path of ['AGENTS.md', 'client', 'runtime/brief.json', 'work/app/items.jsonl', 'work/app/yolo.json', 'checks/app/log.md', 'checks/app/dream.md', 'widgets', 'links', 'runtime/agent-schedules.json', 'work/app/verification-approvals.json']) assert.ok(found.has(path), path)
  const unnamed = [...found].filter(([path]) => notHobkins(path)).map(([path, files]) => `${path} (${[...files].join(', ')})`)
  assert.deepEqual(unnamed, [], "Name these in host/src/backup.ts as Hobkin's own, or leave them out on purpose there")
})

test("a home that Hobkin and this host start holds nothing a backup would leave out as not Hobkin's own", async (t) => {
  const root = join(temporaryDirectory(t), 'home')
  const host = await hostFor(t, { root, backupsDir: join(dirname(root), 'kept') })
  const client = await Client.connect(host)
  t.after(() => client.close())
  await client.live()
  // A project's folder laid out as Hobkin's work store names its parts.
  for (const [key, path] of Object.entries(paths(root, 'app'))) {
    if (['directory', 'trees', 'prs', 'clone', 'lookTree', 'oldDoTree'].includes(key)) mkdirSync(path, { recursive: true })
    else writeFileSync(path, '')
  }
  const { strays, records } = homeContents(host.root)
  assert.ok(records.includes('runtime/') && records.includes('config.json'), records.join(', '))
  assert.deepEqual(strays, [])
})

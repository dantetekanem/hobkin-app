/**
 * The packages a change needs, in the review's own checkout (087-review-test-coverage, S1). The checkout borrows the
 * project folder's installs where the change's lockfile is the folder's own, every `node_modules` the project has,
 * nested ones too. Where the change's lockfile is not the folder's, as when the change adds or updates a dependency, or
 * the folder has nothing to lend, the checkout installs its own, the project's own way, with the lockfile frozen. Ruby's
 * gems are the Ruby's: `bundle check` says whether the change's are there, and `bundle install` puts in what is missing,
 * as the user's own would.
 *
 * In the user's reviews of 2026-12-03, about 560 of 985 changed parts went unproven because their tests "could not
 * start here", for a package or a gem the checkout did not have.
 */
import { createHash } from 'node:crypto'
import { access, lstat, mkdir, readdir, readFile, readlink, realpath, rm, rmdir, symlink, unlink, writeFile } from 'node:fs/promises'
import { dirname, join, sep } from 'node:path'
import { runProgram, type ProgramRun, type RunOptions } from '../../../packages/change-review/src/git.ts'

export type GitRun = (cwd: string, ...args: string[]) => Promise<string>
export type ProgramRunner = (program: string, args: readonly string[], options: RunOptions) => Promise<ProgramRun>

/** A JavaScript lockfile, and the frozen install its own package manager does, with lifecycle scripts disabled. */
export const JS_LOCKFILES: readonly { file: string; command: readonly string[] }[] = [
  { file: 'bun.lock', command: ['bun', 'install', '--frozen-lockfile', '--ignore-scripts'] },
  { file: 'bun.lockb', command: ['bun', 'install', '--frozen-lockfile', '--ignore-scripts'] },
  { file: 'package-lock.json', command: ['npm', 'ci', '--ignore-scripts'] },
  { file: 'pnpm-lock.yaml', command: ['pnpm', 'install', '--frozen-lockfile', '--ignore-scripts', '--ignore-pnpmfile', '--config.ignore-scripts=true'] },
  { file: 'yarn.lock', command: ['yarn', 'install', '--immutable'] },
]

const ALLOWED_INSTALL_ENV: readonly string[] = [
  'PATH',
  'HOME',
  'TMPDIR',
  'USER',
  'LANG',
  'LC_ALL',
  'TERM',
  'CI',
  'NO_COLOR',
  'COREPACK_ENABLE_DOWNLOAD_PROMPT',
  'BUN_INSTALL',
]

/** Restricts package-manager environment to a minimal allowlist and disables lifecycle scripts. */
export function installEnv(inherited: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const clean: NodeJS.ProcessEnv = {}
  for (const key of ALLOWED_INSTALL_ENV) {
    const value = inherited[key]
    if (value !== undefined) clean[key] = value
  }
  clean.npm_config_ignore_scripts = 'true'
  clean.YARN_ENABLE_SCRIPTS = 'false'
  return clean
}

const EMPTY_YAML_VALUE = /^(?:|null|~|""|''|\[\s*\])$/i

/** Strips inline `# ...` comments outside quotes on a single YAML line. */
function stripYamlComment(line: string): string {
  let quote: '"' | "'" | null = null
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!
    if (quote) {
      if (ch === '\\' && quote === '"') {
        i += 1
        continue
      }
      if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === "'") quote = ch
    else if (ch === '#' && (i === 0 || /\s/.test(line[i - 1]!))) return line.slice(0, i)
  }
  return line
}

function hasUnsafeYarnrcYml(content: string): string | null {
  const lines = content.split(/\r?\n/)
  for (let i = 0; i < lines.length; i += 1) {
    const raw = stripYamlComment(lines[i]!)
    if (!raw.trim()) continue
    const match = /(?:^|[\s{,])['"]?(yarnPath|plugins)['"]?\s*:(.*)$/.exec(raw)
    if (!match) continue
    const key = match[1]!
    // Strip trailing flow-closing braces/commas when checking emptiness.
    const rest = match[2]!.replace(/[},]+\s*$/, '').trim()
    if (rest && !EMPTY_YAML_VALUE.test(rest)) {
      return `configures ${key}`
    }
    if (!rest) {
      const indent = raw.length - raw.trimStart().length
      for (let j = i + 1; j < lines.length; j += 1) {
        const next = stripYamlComment(lines[j]!)
        if (!next.trim()) continue
        const nextIndent = next.length - next.trimStart().length
        const nextTrim = next.trimStart()
        if (nextIndent > indent || (key === 'plugins' && nextIndent === indent && nextTrim.startsWith('-'))) {
          return `configures ${key}`
        }
        break
      }
    }
  }
  return null
}

function hasUnsafeNpmrc(content: string): string | null {
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#') || line.startsWith(';')) continue
    const match = /^(script-shell|onload-script|pnpmfile|global-pnpmfile)\s*=/i.exec(line)
    if (match) return `configures ${match[1]!.toLowerCase()}`
  }
  return null
}

/** Directories from `join(tree, dir)` walking up to `tree` (inclusive), since package managers inherit parent configs. */
function ancestorDirs(tree: string, dir: string): string[] {
  const dirs: string[] = []
  let current = dir
  for (;;) {
    dirs.push(current ? join(tree, current) : tree)
    if (!current) break
    const slash = current.lastIndexOf('/')
    current = slash >= 0 ? current.slice(0, slash) : ''
  }
  return dirs
}

/**
 * Inspects repository package-manager config files before installing and returns a human-readable refusal reason if
 * untrusted executable hooks, custom binaries, or plugins are configured; otherwise null.
 */
export async function unsafeInstallConfig(tree: string, dir: string, manager: string): Promise<string | null> {
  const dirs = ancestorDirs(tree, dir)
  const readRegularConfig = async (filePath: string, label: string): Promise<{ text: string | null; refusal: string | null }> => {
    const stat = await entryAt(filePath)
    if (!stat) return { text: null, refusal: null }
    if (stat.isSymbolicLink() || !stat.isFile()) return { text: null, refusal: `${label} is not a regular file.` }
    try {
      return { text: await readFile(filePath, 'utf8'), refusal: null }
    } catch {
      return { text: null, refusal: `${label} could not be read safely.` }
    }
  }

  for (const folder of dirs) {
    if (manager === 'yarn') {
      for (const name of ['.yarnrc.yml', '.yarnrc.yaml']) {
        const { text, refusal } = await readRegularConfig(join(folder, name), name)
        if (refusal) return refusal
        if (text !== null) {
          const problem = hasUnsafeYarnrcYml(text)
          if (problem) return `${name} ${problem}, which can execute untrusted code during install.`
        }
      }
      const classic = await readRegularConfig(join(folder, '.yarnrc'), '.yarnrc')
      if (classic.refusal) return classic.refusal
      if (classic.text !== null) {
        for (const rawLine of classic.text.split(/\r?\n/)) {
          const line = rawLine.trim()
          if (!line || line.startsWith('#')) continue
          if (/^yarn-path(?:\s|$)/i.test(line)) {
            return '.yarnrc configures yarn-path, which can execute untrusted code during install.'
          }
        }
      }
    }
    if (manager === 'npm' || manager === 'pnpm' || manager === 'yarn') {
      const npmrc = await readRegularConfig(join(folder, '.npmrc'), '.npmrc')
      if (npmrc.refusal) return npmrc.refusal
      if (npmrc.text !== null) {
        const problem = hasUnsafeNpmrc(npmrc.text)
        if (problem) return `.npmrc ${problem}, which can execute untrusted code during install.`
      }
    }
  }
  return null
}

/** How long one install may take. */
export const INSTALL_TIMEOUT_MS = 5 * 60_000
/** How deep below the checkout's top a lockfile is looked for, and the folders never looked in. */
const DEPTH = 3
const SKIP = new Set(['node_modules', '.git', 'vendor', 'tmp', 'dist', 'build', 'coverage'])
/** Caches tools keep inside an install. Never linked, so a tool run in the checkout makes its own there. */
const CACHES = new Set(['.cache', '.vite', '.vite-temp', '.vitest'])

/** What was done for one lockfile, kept beside the checkout so the same lockfile is never installed twice. */
interface Done {
  hash: string
  /** The checkout holds an install of its own there, not links. */
  installed: boolean
  ok: boolean
  /** What it said, for the review. */
  line: string
}
type Kept = Record<string, Done>

const exists = (path: string) => access(path).then(() => true, error => { if (error.code === 'ENOENT') return false; throw error })
const entryAt = (path: string) => lstat(path).catch(error => { if (error.code === 'ENOENT') return null; throw error })

/** The folders of a checkout that hold a lockfile, relative to it, the top first. Never descend through a link. */
export async function lockfilesIn(root: string, depth = DEPTH): Promise<{ dir: string; file: string }[]> {
  const found: { dir: string; file: string }[] = []
  const look = async (dir: string, left: number): Promise<void> => {
    const entries = await readdir(join(root, dir), { withFileTypes: true }).catch(() => [])
    const names = new Set(entries.map(entry => entry.name))
    const js = JS_LOCKFILES.find(({ file }) => names.has(file))
    if (js) found.push({ dir, file: js.file })
    if (left === 0) return
    const folders = entries.filter(entry => entry.isDirectory()).map(entry => entry.name).sort()
    for (const name of folders) {
      if (!SKIP.has(name) && !name.startsWith('.')) await look(dir ? `${dir}/${name}` : name, left - 1)
    }
  }
  await look('', depth)
  return found
}

const hashOf = async (path: string) => {
  try { return createHash('sha256').update(await readFile(path)).digest('hex') }
  catch { return null }
}

const lastWords = (text: string) => text.trim().split('\n').filter((line) => line.trim()).slice(-2).join(' ').slice(0, 240)

/**
 * Readies the packages the change needs in `tree`, the review's checkout of `repo` at the change's commit, and answers
 * with what it said: one line for each install it ran, or found failed before. Nothing is said for a checkout that only
 * borrows the folder's installs, as before. `kept` is the file that remembers each lockfile's install.
 */
export async function readyInstalls({ repo, tree, kept, git, run = runProgram, env = process.env, say }: {
  repo: string
  tree: string
  kept: string
  git: GitRun
  run?: ProgramRunner
  env?: NodeJS.ProcessEnv
  say?: (line: string) => void
}): Promise<string[]> {
  const done = await readKept(kept)
  const lines: string[] = []
  const tell = (line: string) => {
    lines.push(line)
    say?.(line)
  }

  const lockfiles = await lockfilesIn(tree)
  // A project with no JavaScript lockfile at its top still borrows the folder's install there, as it always has.
  if (!lockfiles.some(({ dir }) => dir === '')) await linkModules({ repo, from: join(repo, 'node_modules'), to: join(tree, 'node_modules'), tree, dir: '', git })

  const scrubbedEnv = installEnv(env)
  for (const { dir, file } of lockfiles) {
    const key = dir ? `${dir}/${file}` : file
    const hash = await hashOf(join(tree, dir, file))
    if (!hash) continue

    const modules = join(tree, dir, 'node_modules')
    const lends = await hashOf(join(repo, dir, file)) === hash && await exists(join(repo, dir, 'node_modules'))
    if (lends) {
      // The folder's own install fits the change: the checkout borrows it, and an install of its own from before goes.
      if (done[key]?.installed) await rm(modules, { recursive: true, force: true })
      delete done[key]
      await linkModules({ repo, from: join(repo, dir, 'node_modules'), to: modules, tree, dir, git })
      continue
    }
    const before = done[key]
    if (before?.hash === hash) {
      if (!before.ok) tell(before.line)
      continue
    }
    const command = JS_LOCKFILES.find((lockfile) => lockfile.file === file)!.command
    const unsafe = await unsafeInstallConfig(tree, dir, command[0]!)
    if (unsafe) {
      const where = dir ? ` in ${dir}` : ''
      delete done[key]
      tell(`The change's packages${where} were not installed: ${unsafe}`)
      continue
    }
    done[key] = await install({ tree, dir, file, hash, command, modules, run, env: scrubbedEnv, git })
    tell(done[key].line)
  }

  // Rails apps commonly keep compiled CSS/JS under gitignored `app/assets/builds/*`. Borrow those gitignored
  // built files from the user's checkout so Sprockets/Propshaft view and mailer tests do not crash on missing builds.
  await linkBuiltAssets({ repo, tree, git })

  await writeKept(kept, done)
  return lines
}

/** The checkout's own install of one folder's packages, from its lockfile, frozen. A lockfile the install changed is put back. */
async function install({ tree, dir, file, hash, command, modules, run, env, git }: {
  tree: string
  dir: string
  file: string
  hash: string
  command: readonly string[]
  modules: string
  run: ProgramRunner
  env: NodeJS.ProcessEnv
  git: GitRun
}): Promise<Done> {
  const where = dir ? ` in ${dir}` : ''
  const said = command.join(' ')
  // Links lent before are no install: they go, and the install makes a folder of its own.
  await rm(modules, { recursive: true, force: true })
  // The host runs on Bun: its own Bun installs a Bun project, found or not on the PATH.
  const program = command[0] === 'bun' && process.versions.bun ? process.execPath : command[0]!
  const ran = await run(program, command.slice(1), { cwd: join(tree, dir), env, timeoutMs: INSTALL_TIMEOUT_MS, group: true, maxBytes: 200_000, overflow: 'tail' })
  let line: string
  let ok = false
  if (!ran.started) line = `The change's packages${where} could not be installed: ${ran.reason}.`
  else if (ran.timedOut) line = `Installing the change's packages${where} (${said}) stopped after ${INSTALL_TIMEOUT_MS / 60_000} minutes.`
  else if (ran.code !== 0) line = `Installing the change's packages${where} (${said}) failed: ${lastWords(ran.tail)}`
  else {
    ok = true
    line = `Installed the change's packages in the review's checkout${where} (${said}, ${Math.round(ran.seconds)} s).`
  }
  if (await hashOf(join(tree, dir, file)) !== hash) {
    // An install never changes the change's lockfile here: the checkout must stay the change.
    await git(tree, 'checkout', '--', dir ? `${dir}/${file}` : file).catch(() => {})
    line += ` It changed ${file}, which was put back.`
  }
  return { hash, installed: true, ok, line }
}

/**
 * The checkout gets a real `node_modules` holding a link to every entry of the folder's own but its caches. A link in
 * place of the folder would not match an ignore rule written for a folder (`node_modules/`), so the checkout would look
 * changed and the proof step, which needs a clean checkout, would refuse it. Only a `node_modules` git ignores there
 * is linked. Workspace symlinks pointing inside the project's own repository (outside `node_modules`) are rewritten to
 * point into `tree` so tests run the reviewed commit's own workspace packages instead of the live checkout's.
 */
export async function linkModules({ repo, from, to, tree, dir, git }: { repo?: string; from: string; to: string; tree: string; dir: string; git: GitRun }) {
  const there = await entryAt(to)
  if (!await exists(from) || (there && !there.isDirectory())) return
  if (!there) await mkdir(to, { recursive: true })
  const ignored = await git(tree, 'check-ignore', '-q', dir ? `${dir}/node_modules` : 'node_modules').then(() => true, () => false)
  if (!ignored) {
    if (!there) await rmdir(to)
    return
  }

  const repoRoot = repo ?? (dir ? dirname(from).slice(0, -(dir.length + 1)) : dirname(from))
  const realRepo = await realpath(repoRoot).catch(() => repoRoot)
  const inside = `${realRepo}${sep}`

  const targetFor = async (source: string): Promise<string> => {
    const stat = await entryAt(source)
    if (!stat?.isSymbolicLink()) return source
    const resolved = await realpath(source).catch(() => null)
    if (!resolved) return await readlink(source).catch(() => source)
    const ownPackage = resolved.startsWith(inside) && !resolved.includes(`${sep}node_modules${sep}`)
    return ownPackage ? join(tree, resolved.slice(inside.length)) : source
  }

  const ensureLink = async (source: string, dest: string) => {
    const target = await targetFor(source)
    const existing = await entryAt(dest)
    if (existing) {
      if (!existing.isSymbolicLink()) return
      const current = await readlink(dest).catch(() => null)
      if (current === target) return
      await unlink(dest)
    }
    await symlink(target, dest)
  }

  const pruneLinks = async (folder: string, skipCaches: boolean) => {
    for (const entry of await readdir(folder).catch(() => [])) {
      const link = join(folder, entry)
      const stat = await entryAt(link)
      if (stat?.isSymbolicLink() && (!await exists(link) || (skipCaches && CACHES.has(entry)))) await unlink(link)
    }
  }

  await pruneLinks(to, true)
  for (const entry of await readdir(from)) {
    if (CACHES.has(entry)) continue
    const source = join(from, entry)
    const dest = join(to, entry)
    if (entry.startsWith('@') || entry === '.bin') {
      const children = await readdir(source).catch(() => null)
      if (children) {
        const existing = await entryAt(dest)
        if (existing?.isSymbolicLink()) await unlink(dest)
        if (!existing || existing.isSymbolicLink()) await mkdir(dest, { recursive: true })
        await pruneLinks(dest, false)
        for (const child of children) await ensureLink(join(source, child), join(dest, child))
        continue
      }
    }
    await ensureLink(source, dest)
  }
}

/**
 * Borrows gitignored prebuilt Rails assets (`app/assets/builds/*`) from the user's checkout into the review checkout
 * without touching tracked files (such as `.keep`) or dirtying `git status`.
 */
export async function linkBuiltAssets({ repo, tree, git }: { repo: string; tree: string; git: GitRun }): Promise<void> {
  const rel = 'app/assets/builds'
  const from = join(repo, rel)
  const to = join(tree, rel)
  const fromStat = await entryAt(from)
  if (!fromStat?.isDirectory()) return
  const toStat = await entryAt(to)
  if (toStat && !toStat.isDirectory()) return
  if (!toStat && !await exists(join(tree, 'config/application.rb'))) return

  if (toStat) {
    for (const entry of await readdir(to).catch(() => [])) {
      const link = join(to, entry)
      const stat = await entryAt(link)
      if (stat?.isSymbolicLink() && !await exists(link)) await unlink(link)
    }
  }

  const names = (await readdir(from).catch(() => [])).filter((entry) => entry !== '.keep' && !entry.startsWith('.'))
  if (!names.length) return

  const candidates: string[] = []
  for (const name of names) {
    const dest = join(to, name)
    const existing = await entryAt(dest)
    if (existing && !existing.isSymbolicLink()) continue
    candidates.push(`${rel}/${name}`)
  }
  if (!candidates.length) return

  const ignoredRaw = await git(tree, '-c', 'core.quotePath=false', 'check-ignore', '--', ...candidates).catch(() => '')
  const ignored = new Set(ignoredRaw.split(/\r?\n/).filter(Boolean))
  if (!ignored.size) return

  if (!toStat) await mkdir(to, { recursive: true })
  for (const relPath of ignored) {
    const name = relPath.slice(rel.length + 1)
    if (!name || name.includes('/')) continue
    const source = join(from, name)
    const dest = join(to, name)
    const existing = await entryAt(dest)
    if (existing?.isSymbolicLink()) {
      if ((await readlink(dest).catch(() => null)) === source) continue
      await unlink(dest)
    } else if (existing) {
      continue
    }
    await symlink(source, dest)
  }
}

async function readKept(file: string): Promise<Kept> {
  try {
    const kept = JSON.parse(await readFile(file, 'utf8')) as unknown
    return kept && typeof kept === 'object' && !Array.isArray(kept) ? (kept as Kept) : {}
  } catch {
    return {}
  }
}

async function writeKept(file: string, kept: Kept) {
  try {
    await writeFile(file, JSON.stringify(kept), { mode: 0o600 })
  } catch {
    // Forgotten, an install runs again next time: nothing worse.
  }
}

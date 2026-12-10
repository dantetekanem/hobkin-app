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
import { access, lstat, mkdir, readdir, readFile, rm, rmdir, symlink, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { runProgram, type ProgramRun, type RunOptions } from '../../../packages/change-review/src/git.ts'

export type GitRun = (cwd: string, ...args: string[]) => Promise<string>
export type ProgramRunner = (program: string, args: readonly string[], options: RunOptions) => Promise<ProgramRun>

/** A JavaScript lockfile, and the frozen install its own package manager does. The first a folder holds is the one. */
export const JS_LOCKFILES: readonly { file: string; command: readonly string[] }[] = [
  { file: 'bun.lock', command: ['bun', 'install', '--frozen-lockfile'] },
  { file: 'bun.lockb', command: ['bun', 'install', '--frozen-lockfile'] },
  { file: 'package-lock.json', command: ['npm', 'ci'] },
  { file: 'pnpm-lock.yaml', command: ['pnpm', 'install', '--frozen-lockfile'] },
  { file: 'yarn.lock', command: ['yarn', 'install', '--immutable'] },
]
const GEMFILE_LOCK = 'Gemfile.lock'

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
    if (names.has(GEMFILE_LOCK)) found.push({ dir, file: GEMFILE_LOCK })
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
  if (!lockfiles.some(({ dir, file }) => dir === '' && file !== GEMFILE_LOCK)) await linkModules({ from: join(repo, 'node_modules'), to: join(tree, 'node_modules'), tree, dir: '', git })

  for (const { dir, file } of lockfiles) {
    const key = dir ? `${dir}/${file}` : file
    const hash = await hashOf(join(tree, dir, file))
    if (!hash) continue

    if (file === GEMFILE_LOCK) {
      const result = await bundle({ tree, dir, hash, before: done[key], run, env })
      if (result) {
        done[key] = result
        tell(result.line)
      }
      continue
    }

    const modules = join(tree, dir, 'node_modules')
    const lends = await hashOf(join(repo, dir, file)) === hash && await exists(join(repo, dir, 'node_modules'))
    if (lends) {
      // The folder's own install fits the change: the checkout borrows it, and an install of its own from before goes.
      if (done[key]?.installed) await rm(modules, { recursive: true, force: true })
      delete done[key]
      await linkModules({ from: join(repo, dir, 'node_modules'), to: modules, tree, dir, git })
      continue
    }
    const before = done[key]
    if (before?.hash === hash) {
      if (!before.ok) tell(before.line)
      continue
    }
    const command = JS_LOCKFILES.find((lockfile) => lockfile.file === file)!.command
    done[key] = await install({ tree, dir, file, hash, command, modules, run, env, git })
    tell(done[key].line)
  }

  await writeKept(kept, done)
  return lines
}

/** Ruby: what the change's lockfile names is in the Ruby's gems, or `bundle install` puts in what is missing, once per lockfile. */
async function bundle({ tree, dir, hash, before, run, env }: { tree: string; dir: string; hash: string; before: Done | undefined; run: ProgramRunner; env: NodeJS.ProcessEnv }): Promise<Done | null> {
  const cwd = join(tree, dir)
  const bundled = { ...env, BUNDLE_GEMFILE: join(cwd, 'Gemfile'), BUNDLE_FROZEN: 'true' }
  const checked = await run('bundle', ['check'], { cwd, env: bundled, timeoutMs: 60_000, group: true })
  if (checked.started && checked.code === 0) return null
  if (!checked.started) return { hash, installed: false, ok: false, line: `The change's gems could not be checked: bundle is not on this host's PATH (${checked.reason}).` }
  if (before?.hash === hash && !before.ok) return before

  const ran = await run('bundle', ['install'], { cwd, env: bundled, timeoutMs: INSTALL_TIMEOUT_MS, group: true, maxBytes: 200_000, overflow: 'tail' })
  const where = dir ? ` in ${dir}` : ''
  if (!ran.started) return { hash, installed: false, ok: false, line: `The change's gems could not be installed${where}: ${ran.reason}.` }
  if (ran.timedOut) return { hash, installed: false, ok: false, line: `Installing the change's gems${where} (bundle install) stopped after ${INSTALL_TIMEOUT_MS / 60_000} minutes.` }
  if (ran.code !== 0) return { hash, installed: false, ok: false, line: `Installing the change's gems${where} (bundle install) failed: ${lastWords(ran.tail)}` }
  return { hash, installed: false, ok: true, line: `Installed the change's gems${where} (bundle install, ${Math.round(ran.seconds)} s).` }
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
 * is linked. The links follow the folder at every review: what it gained is linked, and a link to what it lost goes.
 */
export async function linkModules({ from, to, tree, dir, git }: { from: string; to: string; tree: string; dir: string; git: GitRun }) {
  const there = await entryAt(to)
  if (!await exists(from) || (there && !there.isDirectory())) return
  if (!there) await mkdir(to, { recursive: true })
  const ignored = await git(tree, 'check-ignore', '-q', dir ? `${dir}/node_modules` : 'node_modules').then(() => true, () => false)
  if (!ignored) {
    if (!there) await rmdir(to)
    return
  }
  for (const entry of await readdir(to)) {
    const link = join(to, entry)
    // A link whose install is gone, or one to a cache, which an older checkout linked into the project.
    if ((await lstat(link)).isSymbolicLink() && (!await exists(link) || CACHES.has(entry))) await unlink(link)
  }
  for (const entry of await readdir(from)) {
    if (!CACHES.has(entry) && !await entryAt(join(to, entry))) await symlink(join(from, entry), join(to, entry))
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

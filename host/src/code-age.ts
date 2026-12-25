import { readdirSync, statSync, type Dirent } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * Whether the code this host is running is older than the code on disk. A host loads its code once, when it starts,
 * so every change made to it afterwards waits for the next start. The window reloads its own code as it changes, which
 * makes a host left running look as if a fix had not worked: the window shows the new screens over the old rules. This
 * says so, with how many files changed, so the window can offer to restart the host and nothing else.
 */
export interface HostCode {
  /** When this host started, as an ISO time. */
  startedAt: string
  /** Files of the host's own code changed on disk since then. */
  changed: number
  /** When the newest of them changed, as an ISO time. Null when none did. */
  newestAt: string | null
}

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const CODE = /\.(ts|mjs|js|md|json)$/
/** Folders a host never runs. `window` holds an integration's window code, which the window loads itself. */
const SKIPPED = new Set(['node_modules', 'test', 'tests', 'examples', 'dist', '.git', 'window'])

/** Where the repository's code a host runs lives: its own, what it shares with the window, the change review, and the integrations. */
export function ownRoots(repo: string = REPO): string[] {
  return [
    join(repo, 'host', 'src'),
    join(repo, 'shared'),
    join(repo, 'packages', 'change-review', 'src'),
    join(repo, 'packages', 'change-review', 'prompts'),
    join(repo, 'integrations'),
  ]
}

let cachedRoots: string[] | null = null

/** Where the code a host runs lives: the repository's own, and hobkin itself. */
function roots(): string[] {
  if (cachedRoots) return cachedRoots
  const own = ownRoots()
  try {
    cachedRoots = [...own, dirname(dirname(fileURLToPath(import.meta.resolve('hobkin/src/cli/work/store.mjs'))))]
  } catch {
    cachedRoots = own
  }
  return cachedRoots
}

function newerIn(folder: string, since: number, tally: { changed: number; newest: number }): void {
  let entries: Dirent[]
  try {
    entries = readdirSync(folder, { withFileTypes: true })
  } catch {
    return
  }
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!
    const name = String(entry.name)
    if (SKIPPED.has(name)) continue
    if (entry.isDirectory()) {
      newerIn(join(folder, name), since, tally)
      continue
    }
    if (entry.isFile()) {
      if (!CODE.test(name)) continue
      const stat = statSync(join(folder, name), { throwIfNoEntry: false })
      if (stat && stat.mtimeMs > since) {
        tally.changed += 1
        if (stat.mtimeMs > tally.newest) tally.newest = stat.mtimeMs
      }
      continue
    }
    // Symlinks or unknown Dirent types: follow statSync to preserve exact directory/file semantics.
    const path = join(folder, name)
    const stat = statSync(path, { throwIfNoEntry: false })
    if (!stat) continue
    if (stat.isDirectory()) newerIn(path, since, tally)
    else if (CODE.test(name) && stat.mtimeMs > since) {
      tally.changed += 1
      if (stat.mtimeMs > tally.newest) tally.newest = stat.mtimeMs
    }
  }
}

/** How the code on disk stands against the code a host that started at `startedAt` is running. */
export function hostCode(startedAt: number, folders: readonly string[] = roots()): HostCode {
  const tally = { changed: 0, newest: -Infinity }
  for (let i = 0; i < folders.length; i++) newerIn(folders[i]!, startedAt, tally)
  return {
    startedAt: new Date(startedAt).toISOString(),
    changed: tally.changed,
    newestAt: tally.changed ? new Date(tally.newest).toISOString() : null,
  }
}

/** How long the code on disk must have been left alone before a host restarts for it: a change is often one of several. */
const SETTLED_MS = 60_000

/**
 * Whether a host should restart itself now to load the code on disk. Only a host the app keeps, since that one is
 * started again when it ends. Never while anything runs: no agent, review or chat turn is ever stopped for this.
 * And only once the files have been left alone for a minute.
 */
export function shouldRestart({ changed, newestAt, kept, busy, now }: { changed: number; newestAt: string | null; kept: boolean; busy: boolean; now: number }): boolean {
  if (!kept || busy || changed === 0 || !newestAt) return false
  return now - Date.parse(newestAt) >= SETTLED_MS
}

interface CodeReload {
  kept: boolean
  busy(): boolean
  integrations: { blocksCodeReload(): boolean }
  scan(): HostCode
  retire(): boolean
  restart(code: HostCode): void
}

type ScheduleReload = (check: () => void, delay: number) => () => void

const scheduleReload: ScheduleReload = (check, delay) => {
  const timer = setTimeout(check, delay)
  timer.unref()
  return () => clearTimeout(timer)
}

/** Poll only for an app-kept host. The busy checks, scan, speech hold and signal stay synchronous. */
export function startCodeReload({ kept, busy, integrations, scan, retire, restart }: CodeReload, schedule = scheduleReload): () => void {
  if (!kept) return () => {}

  let stopped = false
  let cancel: (() => void) | undefined
  const stop = () => {
    stopped = true
    cancel?.()
    cancel = undefined
  }
  const quiet = () => {
    if (stopped) return false
    try {
      const idle = !busy() && !integrations.blocksCodeReload()
      return idle && !stopped
    } catch {
      // If we cannot tell whether something is running, try again later without scanning or restarting.
      return false
    }
  }
  const check = () => {
    if (!quiet()) return
    let code: HostCode
    try {
      code = scan()
    } catch {
      // A failed scan is not evidence that the files have settled.
      return
    }
    if (!shouldRestart({ ...code, kept, busy: false, now: Date.now() }) || !quiet() || !retire()) return
    stop()
    restart(code)
  }
  const arm = () => {
    // Spread checks across hosts; this delay never shortens the independent one-minute settle requirement.
    cancel = schedule(() => {
      cancel = undefined
      check()
      if (!stopped) arm()
    }, 20_000 + Math.floor(Math.random() * 5_000))
  }
  arm()
  return stop
}

/** Whether the app started this host and will start another when it ends: the app's own process is its parent. */
export function keptByApp(parentCommand: string): boolean {
  return /(^|\/)hobkin(\.app\/|$|\s)/.test(parentCommand.trim()) || /target\/(debug|release)\/hobkin\b/.test(parentCommand)
}

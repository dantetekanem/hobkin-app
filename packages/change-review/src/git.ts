/**
 * The repository, read through git: what changed between two commits, the diffs, and files as a revision holds them.
 * Every answer comes from the commits, never the working tree, except `head()` and `clean()`, which are about the
 * checkout. git runs as a program of its own, never through a shell, with a time limit, and never asks anything.
 *
 * This file also holds `runProgram`, the one way this package starts a program. The scan and the proof use it too.
 */
import { spawn, type StdioOptions } from 'node:child_process'
import { accessSync, constants as files, existsSync, statSync } from 'node:fs'
import { constants } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import type { ChangedFile, ChangeMeta, Commit, FileDiff, FileStatus, Hunk, RepoReader } from './types.ts'

// ───────────────────────── Running a program ─────────────────────────

export interface RunOptions {
  cwd: string
  env?: NodeJS.ProcessEnv
  timeoutMs: number
  /** How long a program has between SIGTERM and SIGKILL. */
  graceMs?: number
  /** Start it as a process group, and stop the whole group: for programs that start programs of their own. */
  group?: boolean
  signal?: AbortSignal
  /** Written to the program's stdin, which is closed after it. */
  input?: string
  /** Most bytes of stdout kept. Past it, `overflow: 'stop'` stops the program and `'tail'` keeps the last bytes. */
  maxBytes?: number
  overflow?: 'stop' | 'tail'
  /** Send stdout nowhere, for a program whose output is not needed. */
  ignoreStdout?: boolean
}

export type ProgramRun =
  | { started: false; reason: string }
  | {
      started: true
      /** The exit code. A program stopped by a signal reports 128 plus the signal's number, as a shell does. */
      code: number
      signal: NodeJS.Signals | null
      timedOut: boolean
      aborted: boolean
      /** stdout went past `maxBytes`. */
      overflow: boolean
      stdout: Buffer
      stderr: Buffer
      /** The end of stdout and stderr together, in the order they came. */
      tail: string
      /** Measured from start until its output closed, or a moment after it exited. */
      seconds: number
    }

const STDERR_BYTES = 1024 * 1024
const TAIL_BYTES = 16 * 1024
/** How long the output of a program that has exited may stay open before it is cut off from this side. */
const CLOSE_GRACE_MS = 1_000

/** Chunks of output, keeping at most `limit` bytes: the last ones. */
function keeper(limit: number) {
  const chunks: Buffer[] = []
  let kept = 0
  let seen = 0
  return {
    push(chunk: Buffer) {
      seen += chunk.length
      chunks.push(chunk)
      kept += chunk.length
      while (chunks.length > 1 && kept - chunks[0]!.length >= limit) kept -= chunks.shift()!.length
    },
    get seen() {
      return seen
    },
    buffer() {
      const all = Buffer.concat(chunks)
      return all.length > limit ? all.subarray(all.length - limit) : all
    },
  }
}

/** macOS's program for starting another at a lower priority. */
const TASKPOLICY = '/usr/sbin/taskpolicy'
const HAS_TASKPOLICY = process.platform === 'darwin' && existsSync(TASKPOLICY)

/** Detached process groups started by `runProgram` that must be reaped if this process exits before they finish. */
const activeProcessGroups = new Set<number>()
let groupReaperRegistered = false

function registerGroupReaper(): void {
  if (groupReaperRegistered) return
  groupReaperRegistered = true
  process.once('exit', () => {
    for (const pgid of activeProcessGroups) {
      try {
        process.kill(-pgid, 'SIGKILL')
      } catch {
        // Already gone.
      }
    }
    activeProcessGroups.clear()
  })
}

/** Whether `program` is a file that can run where spawn would find it: a path from `cwd`, or a name on the PATH. */
function runnable(program: string, cwd: string, env: NodeJS.ProcessEnv): boolean {
  const places = program.includes('/') ? [program] : (env.PATH ?? '').split(delimiter).filter(Boolean).map((folder) => join(folder, program))
  return places.some((place) => {
    try {
      const full = resolve(cwd, place)
      accessSync(full, files.X_OK)
      return statSync(full).isFile()
    } catch {
      return false
    }
  })
}

/**
 * A group run (a test run, a scan, an agent: programs that start programs of their own) runs at utility priority on
 * macOS, as Hobkin's agents do, so the window and the host keep the fast cores when every core is busy. It is the rule
 * of Hobkin's `src/cli/priority.mjs`, which this package does not import. taskpolicy replaces itself with the program,
 * so its process id, its group, its signals and its pipes stay the program's own. A program that is not there starts
 * as it is, so it fails to start as before.
 */
function atUtilityPriority(program: string, args: readonly string[], { cwd, env, group }: { cwd: string; env: NodeJS.ProcessEnv; group: boolean }) {
  const asItIs = { program, args: [...args] }
  if (!group || !HAS_TASKPOLICY) return asItIs
  if (!runnable(program, cwd, env)) return asItIs
  return { program: TASKPOLICY, args: ['-c', 'utility', program, ...args] }
}

/**
 * Runs a program with no shell. It is stopped with SIGTERM, then SIGKILL, when it outlives `timeoutMs` or `signal`
 * aborts. With `group`, the stop reaches everything it started, and whatever it leaves running when it exits is
 * stopped too, so nothing outlives the run. The run ends when the program has exited and its output has closed; when
 * something it started in a group of its own still holds that output a moment after the exit, the output is cut off.
 */
export function runProgram(program: string, args: readonly string[], options: RunOptions): Promise<ProgramRun> {
  const {
    cwd,
    env = process.env,
    timeoutMs,
    graceMs = 2_000,
    signal,
    input,
    maxBytes = 64 * 1024 * 1024,
    overflow = 'stop',
    ignoreStdout = false,
  } = options
  const group = options.group === true && process.platform !== 'win32'
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve({ started: false, reason: 'it was stopped before it started.' })
    const startedAt = performance.now()
    let child: ReturnType<typeof spawn>
    try {
      const stdio: StdioOptions = [input === undefined ? 'ignore' : 'pipe', ignoreStdout ? 'ignore' : 'pipe', 'pipe']
      const started = atUtilityPriority(program, args, { cwd, env, group })
      child = spawn(started.program, started.args, { cwd, env, detached: group, windowsHide: true, stdio })
      if (group && child.pid !== undefined) {
        registerGroupReaper()
        activeProcessGroups.add(child.pid)
      }
    } catch (error) {
      return resolve({ started: false, reason: error instanceof Error ? error.message : String(error) })
    }
    const stdout = keeper(maxBytes)
    const stderr = keeper(STDERR_BYTES)
    const tail = keeper(TAIL_BYTES)
    let timedOut = false
    let aborted = false
    let overflowed = false
    let settled = false
    let killTimer: NodeJS.Timeout | undefined
    let closeTimer: NodeJS.Timeout | undefined

    const send = (name: NodeJS.Signals) => {
      try {
        if (group && child.pid) process.kill(-child.pid, name)
        else child.kill(name)
      } catch {
        // Already gone.
      }
    }
    const stop = () => {
      send('SIGTERM')
      killTimer ??= setTimeout(() => send('SIGKILL'), graceMs)
    }
    const timer = setTimeout(() => {
      timedOut = true
      stop()
    }, timeoutMs)
    const onAbort = () => {
      aborted = true
      stop()
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    const untrackGroup = () => {
      if (group && child.pid !== undefined) activeProcessGroups.delete(child.pid)
    }
    const done = () => {
      settled = true
      untrackGroup()
      clearTimeout(timer)
      clearTimeout(killTimer)
      clearTimeout(closeTimer)
      signal?.removeEventListener('abort', onAbort)
    }
    const finish = (code: number | null, closedBy: NodeJS.Signals | null) => {
      if (settled) return
      done()
      for (const stream of [child.stdin, child.stdout, child.stderr]) stream?.destroy()
      resolve({
        started: true,
        code: code ?? 128 + (closedBy ? (constants.signals[closedBy] ?? 0) : 0),
        signal: closedBy,
        timedOut,
        aborted,
        overflow: overflowed,
        stdout: stdout.buffer(),
        stderr: stderr.buffer(),
        tail: tail.buffer().toString('utf8'),
        seconds: Math.round(performance.now() - startedAt) / 1000,
      })
    }

    child.stdout?.on('data', (chunk: Buffer) => {
      stdout.push(chunk)
      tail.push(chunk)
      if (overflow === 'stop' && stdout.seen > maxBytes && !overflowed) {
        overflowed = true
        stop()
      }
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr.push(chunk)
      tail.push(chunk)
    })
    child.stdin?.on('error', () => {
      // The program closed its stdin before reading it all; its exit says what happened.
    })
    child.on('error', (error) => {
      if (settled || child.pid !== undefined) return
      done()
      resolve({ started: false, reason: error.message })
    })
    // What the group leaves running when its first program exits is stopped: nothing outlives the run. The output
    // closes once everything holding it lets go, which a program started in a group of its own may never do. The cut
    // waits until output already waiting has been read, even when the grace ran out while this process was busy.
    child.on('exit', (code, closedBy) => {
      clearTimeout(timer)
      if (group) send('SIGKILL')
      untrackGroup()
      closeTimer = setTimeout(() => setImmediate(() => finish(code, closedBy)), CLOSE_GRACE_MS)
    })
    child.on('close', finish)
    if (input !== undefined) child.stdin?.end(input)
  })
}

// ───────────────────────── git ─────────────────────────

export const GIT_TIMEOUT_MS = 60_000
export const GIT_SEARCH_TIMEOUT_MS = 20_000
/** An unscoped check (e.g. proving a document has no readers) is affordable only in a small tree. */
const SMALL_TREE_PATHS = 256
const GIT_MAX_BYTES = 512 * 1024 * 1024

/** git never prompts, never takes optional locks, and speaks the same language everywhere so its errors can be read. */
const GIT_ENV = { GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_PAGER: 'cat', LC_ALL: 'C', LANGUAGE: '' }
/** Settings that keep git read-only and deterministic: no hooks, no fsmonitor/untracked cache, no external diff, no ext:: transport. */
const GIT_CONFIG = [
  '-c', 'core.quotePath=false',
  '-c', 'color.ui=never',
  '-c', 'core.hooksPath=/dev/null',
  '-c', 'core.fsmonitor=false',
  '-c', 'core.untrackedCache=false',
  '-c', 'diff.external=',
  '-c', 'protocol.ext.allow=never',
  '-c', 'grep.column=false',
]
/** Patches as written in the repository, with the usual prefixes, whatever the user's diff settings are. */
const PATCH = ['--no-color', '--no-ext-diff', '--no-textconv', '--src-prefix=a/', '--dst-prefix=b/']

export interface GitRepo extends RepoReader {
  /** The change from `base` to `head`, from metadata alone. `range` is how the change was named, `base..head` if not given. */
  meta(base: string, head: string, range?: string): Promise<ChangeMeta>
  /** The unified diffs, three lines of context, renames found. Limited to paths at either side when given. */
  diffs(base: string, head: string, paths?: readonly string[]): Promise<FileDiff[]>
  /** Reads several repository blobs via batched `git cat-file --batch`, returning null for missing, non-blob, or binary entries. */
  texts?(specs: readonly { rev: string; path: string }[]): Promise<(string | null)[]>
  /** The best common ancestor, or null when the histories share no commit. */
  mergeBase(a: string, b: string): Promise<string | null>
  /** The commit a name points at, as a full id, or null when it names no commit. */
  resolve(ref: string): Promise<string | null>
  /** The commit checked out. */
  head(): Promise<string>
  /** No tracked file changed and, unless `untracked` is false, no untracked file either. Ignored files do not count. */
  clean(options?: { untracked?: boolean }): Promise<boolean>
  /** The repository's top folder: every path is relative to it. */
  top(): Promise<string>
}

class GitError extends Error {}

const FULL_HEX_SHA = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/
const BATCH_OBJECT = /^[0-9a-f]{40}(?:[0-9a-f]{24})? (blob|tree|commit|tag) (\d+)$/
const CAT_FILE_BATCH_CHUNK = 64

/** A revision or name handed to git is never read as an option or control payload. */
function revision(value: string): string {
  if (!value || value.startsWith('-') || /[\x00-\x1f\x7f]/.test(value)) {
    throw new GitError(`"${value}" looks like an option, not a revision.`)
  }
  return value
}

const firstLine = (text: string) => text.trim().split('\n')[0] ?? ''

/** git at `cwd`, read-only. Commands run at the repository's top folder, so paths are repository-relative. */
export function gitRepo(
  cwd: string,
  { timeoutMs = GIT_TIMEOUT_MS, searchTimeoutMs = GIT_SEARCH_TIMEOUT_MS }: { timeoutMs?: number; searchTimeoutMs?: number } = {},
): GitRepo {
  const env = { ...process.env, ...GIT_ENV }
  const run = async (folder: string, args: readonly string[], ok: readonly number[] = [0], limitMs = timeoutMs) => {
    const search = args[0] === 'grep'
    const result = await runProgram('git', [...GIT_CONFIG, ...args], {
      cwd: folder,
      env: search ? { ...env, GIT_LITERAL_PATHSPECS: '1', GIT_NO_LAZY_FETCH: '1' } : env,
      group: search,
      timeoutMs: limitMs,
      maxBytes: search ? 1024 * 1024 : GIT_MAX_BYTES,
    })
    if (!result.started) throw new GitError(`git could not start: ${result.reason}`)
    if (result.timedOut) throw new GitError(`git ${args[0]} took longer than ${Math.round(limitMs / 1000)} seconds.`)
    if (result.overflow) throw new GitError(`git ${args[0]} exceeded its output limit.`)
    if (!ok.includes(result.code)) throw new GitError(firstLine(result.stderr.toString('utf8')) || `git ${args[0]} stopped with code ${result.code}.`)
    return result
  }
  let topFolder: Promise<string> | undefined
  const top = () => (topFolder ??= run(cwd, ['rev-parse', '--show-toplevel']).then((result) => result.stdout.toString('utf8').trim()))
  const git = async (args: readonly string[], ok?: readonly number[], limitMs?: number) => run(await top(), args, ok, limitMs)
  const out = async (args: readonly string[]) => (await git(args)).stdout.toString('utf8')

  /** Verified full-hex commit SHAs are immutable in Git; mutable refs (HEAD, branches) are never cached. */
  const verifiedShas = new Set<string>()
  const resolvingShas = new Map<string, Promise<string | null>>()
  const resolve = async (ref: string) => {
    const rev = revision(ref)
    if (verifiedShas.has(rev)) return rev
    const isFullSha = FULL_HEX_SHA.test(rev)
    if (isFullSha) {
      const inflight = resolvingShas.get(rev)
      if (inflight) return inflight
    }
    const lookup = (async () => {
      const result = await git(['rev-parse', '--verify', '--quiet', `${rev}^{commit}`], [0, 1])
      if (result.code !== 0) return null
      const sha = result.stdout.toString('utf8').trim()
      if (FULL_HEX_SHA.test(sha)) verifiedShas.add(sha)
      return sha
    })()
    if (isFullSha) {
      resolvingShas.set(rev, lookup)
      const cleanup = () => {
        if (resolvingShas.get(rev) === lookup) resolvingShas.delete(rev)
      }
      lookup.then(cleanup, cleanup)
    }
    return lookup
  }
  const mustResolve = async (ref: string) => {
    const sha = await resolve(ref)
    if (!sha) throw new GitError(`"${ref}" is not a commit in this repository.`)
    return sha
  }

  const text = async (rev: string, path: string): Promise<string | null> => {
    const result = await git(['cat-file', 'blob', `${revision(rev)}:${path}`], [0, 128])
    if (result.code !== 0) {
      // A missing path, or a folder, is null; a revision that does not exist is the caller's mistake.
      await mustResolve(rev)
      return null
    }
    return isBinary(result.stdout) ? null : result.stdout.toString('utf8')
  }

  const texts = async (specs: readonly { rev: string; path: string }[]): Promise<(string | null)[]> => {
    if (specs.length === 0) return []
    for (const spec of specs) revision(spec.rev)
    const results: (string | null)[] = new Array(specs.length).fill(null)
    const unique: { rev: string; path: string; indices: number[] }[] = []
    const byKey = new Map<string, number>()
    const singleIndices: number[] = []
    for (let i = 0; i < specs.length; i += 1) {
      const spec = specs[i]!
      if (spec.rev.includes('\n') || spec.rev.includes('\r') || spec.path.includes('\n') || spec.path.includes('\r')) {
        singleIndices.push(i)
        continue
      }
      const key = `${spec.rev}\0${spec.path}`
      const existing = byKey.get(key)
      if (existing !== undefined) {
        unique[existing]!.indices.push(i)
      } else {
        byKey.set(key, unique.length)
        unique.push({ rev: spec.rev, path: spec.path, indices: [i] })
      }
    }

    const revsToVerify = new Set<string>()
    for (let start = 0; start < unique.length; start += CAT_FILE_BATCH_CHUNK) {
      const chunk = unique.slice(start, start + CAT_FILE_BATCH_CHUNK)
      const input = chunk.map((item) => `${item.rev}:${item.path}\n`).join('')
      const result = await runProgram('git', [...GIT_CONFIG, 'cat-file', '--batch'], {
        cwd: await top(),
        env,
        timeoutMs,
        maxBytes: GIT_MAX_BYTES,
        input,
      })
      if (!result.started) throw new GitError(`git could not start: ${result.reason}`)
      if (result.timedOut) throw new GitError(`git cat-file took longer than ${Math.round(timeoutMs / 1000)} seconds.`)
      const fallbackSingle = async () => {
        for (const item of chunk) {
          const value = await text(item.rev, item.path)
          for (const index of item.indices) results[index] = value
        }
      }
      if (result.overflow || result.code !== 0) {
        await fallbackSingle()
        continue
      }
      const buf = result.stdout
      let offset = 0
      let parsedAll = true
      const chunkValues: (string | null)[] = new Array(chunk.length).fill(null)
      for (let idx = 0; idx < chunk.length; idx += 1) {
        const nl = buf.indexOf(0x0a, offset)
        if (nl < 0) {
          parsedAll = false
          break
        }
        const header = buf.subarray(offset, nl).toString('utf8')
        offset = nl + 1
        const match = BATCH_OBJECT.exec(header)
        if (match) {
          const type = match[1]!
          const size = Number(match[2]!)
          if (offset + size > buf.length) {
            parsedAll = false
            break
          }
          const body = buf.subarray(offset, offset + size)
          offset += size + 1
          if (type === 'blob') {
            chunkValues[idx] = isBinary(body) ? null : body.toString('utf8')
          } else {
            revsToVerify.add(chunk[idx]!.rev)
          }
        } else {
          revsToVerify.add(chunk[idx]!.rev)
        }
      }
      if (!parsedAll) {
        await fallbackSingle()
        continue
      }
      for (let idx = 0; idx < chunk.length; idx += 1) {
        const value = chunkValues[idx]!
        for (const index of chunk[idx]!.indices) results[index] = value
      }
    }

    for (const rev of revsToVerify) await mustResolve(rev)
    for (const index of singleIndices) {
      const spec = specs[index]!
      results[index] = await text(spec.rev, spec.path)
    }
    return results
  }

  return {
    top,
    resolve,
    head: () => mustResolve('HEAD'),

    async mergeBase(a, b) {
      const result = await git(['merge-base', revision(a), revision(b)], [0, 1])
      return result.code === 0 ? result.stdout.toString('utf8').trim() : null
    },

    async clean({ untracked = true } = {}) {
      const status = await out(['status', '--porcelain=v1', '-z', `--untracked-files=${untracked ? 'normal' : 'no'}`])
      return status.length === 0
    },

    text,
    texts,

    async list(rev, folder) {
      const path = folder.replace(/^\.\/+/, '').replace(/\/+$/, '')
      const listed = await out(['ls-tree', '-r', '--name-only', '-z', '--full-tree', revision(rev), ...(path && path !== '.' ? ['--', path] : [])])
      return listed.split('\0').filter(Boolean)
    },

    async grep(rev, pattern, paths) {
      if (paths && paths.length === 0) return []
      if (!paths) {
        // Read path names, not blobs. Stop the listing early on a giant or incomplete checkout.
        const tree = await runProgram('git', [...GIT_CONFIG, 'ls-tree', '-r', '-z', '--name-only', revision(rev)], {
          cwd: await top(), env: { ...env, GIT_NO_LAZY_FETCH: '1' }, group: true, timeoutMs: Math.min(searchTimeoutMs, 1000), maxBytes: 16 * 1024,
        })
        if (!tree.started || tree.code !== 0 || tree.timedOut || tree.overflow || tree.stdout.toString().split('\0').length - 1 > SMALL_TREE_PATHS) {
          throw new GitError('This revision requires a component scope to search.')
        }
      }
      const result = await git(['grep', '--threads=2', '-n', '-z', '-I', '-E', '--full-name', '--no-color', '-e', pattern, revision(rev), '--', ...(paths ?? [])], [0, 1], searchTimeoutMs)
      if (/^(error|fatal):/m.test(result.stderr.toString('utf8'))) throw new GitError(firstLine(result.stderr.toString('utf8')))
      return result.code === 0 ? grepHits(result.stdout.toString('utf8'), `${rev}:`) : []
    },

    async meta(base, head, range) {
      const [baseSha, headSha] = await Promise.all([mustResolve(base), mustResolve(head)])
      const [combined, log] = await Promise.all([
        out(['diff', '--raw', '--numstat', '-M', '-z', '--no-ext-diff', '--no-textconv', baseSha, headSha, '--']),
        out(['log', '-z', '--no-color', '--no-show-signature', '--encoding=UTF-8', '--reverse', '--date=short', '--format=%H%x1f%ad%x1f%an%x1f%s%x1f%b', `${baseSha}..${headSha}`, '--']),
      ])
      const commits = commitsOf(log)
      return {
        range: range ?? `${base}..${head}`,
        base: baseSha,
        head: headSha,
        files: changedFilesFromCombined(combined),
        commits,
        description: { source: commits.length ? 'commits' : 'none' },
      }
    },

    async diffs(base, head, paths) {
      if (paths && paths.length === 0) return []
      const [baseSha, headSha] = await Promise.all([mustResolve(base), mustResolve(head)])
      let pathspec: string[] = []
      let wanted: Set<string> | undefined
      if (paths) {
        // A rename is found only when both of its sides are in the pathspec, so each path brings its old one along.
        wanted = new Set(paths)
        const sides = renameSides(await out(['diff', '--name-status', '-M', '-z', '--no-ext-diff', '--no-textconv', baseSha, headSha, '--']))
        pathspec = ['--', ...new Set(paths.flatMap((path) => [path, ...(sides.get(path) ?? [])]))]
      }
      const patch = await out(['diff', ...PATCH, '-U3', '-M', baseSha, headSha, ...pathspec])
      const diffs = parsePatch(patch)
      return wanted ? diffs.filter((diff) => wanted.has(diff.path) || (diff.oldPath !== undefined && wanted.has(diff.oldPath))) : diffs
    },
  }
}

/** git's own test: a NUL byte in the first 8000 bytes makes a file binary. */
function isBinary(bytes: Buffer): boolean {
  return bytes.subarray(0, 8000).includes(0)
}

/** `git grep -n -z` lines: `<rev>:<path>\0<line>\0<text>`. */
function grepHits(output: string, prefix: string): { path: string; line: number; text: string }[] {
  const hits: { path: string; line: number; text: string }[] = []
  for (const row of output.split('\n')) {
    const [where, line, ...text] = row.split('\0')
    if (!where || !line) continue
    hits.push({ path: where.startsWith(prefix) ? where.slice(prefix.length) : where, line: Number(line), text: text.join('\0') })
  }
  return hits
}

// ───────────────────────── Metadata ─────────────────────────

const STATUS: Record<string, FileStatus> = { A: 'added', M: 'modified', D: 'deleted', R: 'renamed', C: 'copied', T: 'modified' }

interface NameStatus {
  path: string
  oldPath?: string
  status: FileStatus
  similarity?: number
}

/** `git diff --name-status -z`: `X\0path\0`, or `R090\0old\0new\0` for a rename or copy. */
function nameStatus(output: string): NameStatus[] {
  const parts = output.split('\0')
  const entries: NameStatus[] = []
  for (let at = 0; at < parts.length; ) {
    const code = parts[at++]
    if (!code) continue
    const status = STATUS[code[0]!] ?? 'modified'
    if (status === 'renamed' || status === 'copied') {
      const oldPath = parts[at++] ?? ''
      const path = parts[at++] ?? ''
      entries.push({ path, oldPath, status, similarity: Number(code.slice(1)) })
    } else {
      entries.push({ path: parts[at++] ?? '', status })
    }
  }
  return entries
}

/** For each side of a rename or copy, the path at its other side. */
function renameSides(output: string): Map<string, string[]> {
  const sides = new Map<string, string[]>()
  const pair = (one: string, other: string) => {
    const list = sides.get(one)
    if (list) list.push(other)
    else sides.set(one, [other])
  }
  for (const { path, oldPath } of nameStatus(output)) {
    if (oldPath === undefined) continue
    pair(path, oldPath)
    pair(oldPath, path)
  }
  return sides
}

const RAW_HEADER = /^:\d{6} \d{6} [0-9a-f]+ [0-9a-f]+ ([A-Z]\d*)$/

/** `git diff --raw --numstat -M -z`: `--raw` entries followed by `--numstat` entries in one git invocation. */
function changedFilesFromCombined(output: string): ChangedFile[] {
  const parts = output.split('\0')
  const entries: NameStatus[] = []
  let at = 0
  while (at < parts.length) {
    const part = parts[at]
    if (!part) {
      at += 1
      continue
    }
    const raw = RAW_HEADER.exec(part)
    if (!raw) break
    at += 1
    const code = raw[1]!
    const status = STATUS[code[0]!] ?? 'modified'
    if (status === 'renamed' || status === 'copied') {
      const oldPath = parts[at++] ?? ''
      const path = parts[at++] ?? ''
      entries.push({ path, oldPath, status, similarity: Number(code.slice(1)) })
    } else {
      entries.push({ path: parts[at++] ?? '', status })
    }
  }
  const counts = new Map<string, { added: number; deleted: number; binary: boolean }>()
  while (at < parts.length) {
    const entry = parts[at++]
    if (!entry) continue
    const [added = '', deleted = '', ...rest] = entry.split('\t')
    let path = rest.join('\t')
    if (path === '') {
      at += 1
      path = parts[at++] ?? ''
    }
    const binary = added === '-' && deleted === '-'
    counts.set(path, { added: binary ? 0 : Number(added), deleted: binary ? 0 : Number(deleted), binary })
  }
  return entries.map(({ path, oldPath, status: fileStatus, similarity }) => {
    const { added, deleted, binary } = counts.get(path) ?? { added: 0, deleted: 0, binary: false }
    return {
      path,
      ...(oldPath !== undefined ? { oldPath } : {}),
      status: fileStatus,
      added,
      deleted,
      binary,
      ...(similarity !== undefined ? { similarity } : {}),
    }
  })
}

/** `git log -z` with fields split by the unit separator; the body is last, so it may hold anything else. */
function commitsOf(log: string): Commit[] {
  return log
    .split('\0')
    .map((record) => record.replace(/^\n/, ''))
    .filter(Boolean)
    .map((record) => {
      const [sha = '', date = '', author = '', subject = '', ...body] = record.split('\x1f')
      const text = body.join('\x1f').trim()
      return { sha, date, author, subject, ...(text ? { body: text } : {}) }
    })
}

// ───────────────────────── Patches ─────────────────────────

/** A path as git writes it in a patch: C-quoted when it holds a tab, a newline, a quote or a backslash. */
function unquote(path: string): string {
  if (!path.startsWith('"') || !path.endsWith('"')) return path
  const bytes: number[] = []
  const escapes: Record<string, number> = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, '"': 34, '\\': 92 }
  const body = Buffer.from(path.slice(1, -1), 'utf8')
  for (let at = 0; at < body.length; at++) {
    const byte = body[at]!
    if (byte !== 92) {
      bytes.push(byte)
      continue
    }
    const next = String.fromCharCode(body[at + 1] ?? 0)
    if (/[0-7]/.test(next)) {
      bytes.push(parseInt(body.subarray(at + 1, at + 4).toString('latin1'), 8))
      at += 3
    } else {
      bytes.push(escapes[next] ?? body[at + 1]!)
      at += 1
    }
  }
  return Buffer.from(bytes).toString('utf8')
}

/** The path after `--- ` or `+++ `, without its prefix; git adds a tab after a path with a space in it. */
function sidePath(rest: string, prefix: string): string | null {
  const path = unquote(rest.replace(/\t$/, ''))
  if (path === '/dev/null') return null
  return path.startsWith(prefix) ? path.slice(prefix.length) : path
}

/** `diff --git a/X b/X` names one path twice when nothing was renamed: half of what follows `a/`, less ` b/`. */
function headerPath(line: string): string | null {
  const rest = line.slice('diff --git '.length)
  if (rest.startsWith('"')) {
    const end = rest.indexOf('" ', 1)
    return end > 0 ? sidePath(rest.slice(0, end + 1), 'a/') : null
  }
  const size = (rest.length - 5) / 2
  if (!Number.isInteger(size) || size <= 0) return null
  const path = rest.slice(2, 2 + size)
  return rest === `a/${path} b/${path}` ? path : null
}

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/

/** Unified diffs of `git diff`, one per file. Hunk lines are read by the counts in their header, never by their look. */
export function parsePatch(patch: string): FileDiff[] {
  const lines = patch.split('\n')
  const diffs: FileDiff[] = []
  let at = 0
  while (at < lines.length) {
    const header = lines[at]!
    if (!header.startsWith('diff --git ')) {
      at += 1
      continue
    }
    at += 1
    let oldPath: string | null = null
    let newPath: string | null = null
    let movedFrom: string | null = null
    let movedTo: string | null = null
    const hunks: Hunk[] = []
    while (at < lines.length && !lines[at]!.startsWith('diff --git ')) {
      const line = lines[at]!
      const hunk = HUNK.exec(line)
      if (hunk) {
        // A header without a count means one line.
        const parsed: Hunk = {
          oldStart: Number(hunk[1]),
          oldLines: hunk[2] === undefined ? 1 : Number(hunk[2]),
          newStart: Number(hunk[3]),
          newLines: hunk[4] === undefined ? 1 : Number(hunk[4]),
          lines: [],
        }
        at += 1
        let oldLeft = parsed.oldLines
        let newLeft = parsed.newLines
        while (at < lines.length && (oldLeft > 0 || newLeft > 0)) {
          const body = lines[at]!
          at += 1
          if (body.startsWith('\\')) continue
          // A blank line is unchanged context written without its leading space.
          const sign = body === '' ? ' ' : body[0]
          if (sign === '+') newLeft -= 1
          else if (sign === '-') oldLeft -= 1
          else {
            oldLeft -= 1
            newLeft -= 1
          }
          parsed.lines.push(body === '' ? ' ' : body)
        }
        while (at < lines.length && lines[at]!.startsWith('\\')) at += 1
        hunks.push(parsed)
        continue
      }
      if (line.startsWith('--- ')) oldPath = sidePath(line.slice(4), 'a/')
      else if (line.startsWith('+++ ')) newPath = sidePath(line.slice(4), 'b/')
      else if (line.startsWith('rename from ') || line.startsWith('copy from ')) movedFrom = unquote(line.slice(line.indexOf(' from ') + 6))
      else if (line.startsWith('rename to ') || line.startsWith('copy to ')) movedTo = unquote(line.slice(line.indexOf(' to ') + 4))
      at += 1
    }
    const path = movedTo ?? newPath ?? oldPath ?? headerPath(header)
    if (path === null) continue
    const before = movedFrom ?? (movedTo ? oldPath : null)
    diffs.push({ path, ...(before && before !== path ? { oldPath: before } : {}), hunks })
  }
  return diffs
}

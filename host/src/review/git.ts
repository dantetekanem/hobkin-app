/**
 * Reads a change from a git repository for the review passes. Only `git log`, `git diff`, `git merge-base`,
 * `git rev-parse`, `git rev-list` and `git show` ever run, so the repository is never changed.
 */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { ChangeReader, ChangedPath, FileRead } from '#shared/review/capture.ts'

const run = promisify(execFile)
const MAX_BYTES = 64 * 1024 * 1024
const GIT_TIMEOUT_MS = 30_000

/** Hardened git config flags preventing repository hooks, fsmonitor daemons, external diff helpers, and ext:: transport. */
export const HARDENED_GIT_CONFIG: readonly string[] = [
  '-c', 'core.hooksPath=/dev/null',
  '-c', 'core.fsmonitor=false',
  '-c', 'core.untrackedCache=false',
  '-c', 'diff.external=',
  '-c', 'protocol.ext.allow=never',
]

const CONTROL_OR_SPACE = /[\x00-\x20\x7f]/
const BAD_REF_CHARS = /[:~^?*[\]\\]/

/** Validates a git branch name against option injection, refspec syntax, traversal, whitespace, and control characters. */
export function isSafeBranchName(name: string): boolean {
  if (!name || name === '@' || name.startsWith('-') || name.startsWith('/') || name.endsWith('/') || name.endsWith('.')) return false
  if (CONTROL_OR_SPACE.test(name) || BAD_REF_CHARS.test(name)) return false
  if (name.includes('..') || name.includes('@{') || name.includes('//')) return false
  return name.split('/').every((segment) => segment.length > 0 && !segment.startsWith('.') && !segment.endsWith('.lock'))
}

/** Validates a `.git/config` remote name against option injection, refspec syntax, traversal, whitespace, and control characters. */
export function isSafeRemoteName(name: string): boolean {
  if (!name || name.startsWith('-') || name.startsWith('/') || name.endsWith('/') || name.startsWith('.') || name.endsWith('.')) return false
  if (CONTROL_OR_SPACE.test(name) || BAD_REF_CHARS.test(name)) return false
  if (name.includes('..') || name.includes('@{') || name.includes('//')) return false
  return true
}

/** Validates a git remote URL/path or name passed as a positional argument (blocks leading `-`, control chars, and `ext::`). */
export function isSafeRemoteArg(remote: string): boolean {
  if (!remote || remote.startsWith('-')) return false
  if (/[\x00-\x1f\x7f]/.test(remote)) return false
  if (/^ext::/i.test(remote)) return false
  return true
}

/** Validates a revision argument handed to local git commands so it can never be parsed as an option or control payload. */
export function safeGitRev(rev: string, label = 'revision'): string {
  if (!rev || rev.startsWith('-') || /[\x00-\x1f\x7f]/.test(rev)) {
    throw new Error(`Invalid git ${label}: ${JSON.stringify(rev)}`)
  }
  return rev
}

export interface GitCommit {
  hash: string
  parent: string
  subject: string
}

export interface GitReader extends ChangeReader {
  commit(ref: string): Promise<GitCommit>
  /** The commit a name points at, or null when it names nothing. */
  resolve(ref: string): Promise<string | null>
  /** The last commit `commit` shares with the other lines of history: with one, or with any of several taken together. */
  mergeBase(commit: string, ...others: string[]): Promise<string>
  /** A file's text at a commit, or null when it is not there or is binary. */
  text(commit: string, path: string): Promise<string | null>
  /** Whether `older` is `newer` or one of its ancestors. */
  contains(newer: string, older: string): Promise<boolean>
  /** Where `into` stood before the merge that brought `head` into it, or null when no merge did, as for a fast-forward. */
  beforeMergeOf(head: string, into: string): Promise<string | null>
}

export function gitReader(repository: string): GitReader {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' }
  const git = async (...args: string[]) =>
    (await run('git', ['-C', repository, ...HARDENED_GIT_CONFIG, ...args], { encoding: 'buffer', maxBuffer: MAX_BYTES, timeout: GIT_TIMEOUT_MS, env })).stdout

  const read = async (commit: string, path: string): Promise<FileRead> => {
    if (!commit || commit.startsWith('-') || /[\x00-\x1f\x7f]/.test(commit) || path.includes('\0')) return { kind: 'missing' }
    let bytes: Buffer
    try {
      bytes = await git('show', '--no-ext-diff', '--no-textconv', `${commit}:${path}`)
    } catch {
      return { kind: 'missing' }
    }
    // The same test git uses: a zero byte near the start means the file is not text.
    if (bytes.subarray(0, 8000).includes(0)) return { kind: 'binary' }
    return { kind: 'text', text: bytes.toString('utf8') }
  }

  return {
    read,
    async text(commit, path) {
      const file = await read(commit, path)
      return file.kind === 'text' ? file.text : null
    },
    async commit(ref) {
      const safe = safeGitRev(ref)
      const [hash = '', parents = '', subject = ''] = (await git('log', '-1', '--format=%H%n%P%n%s', safe, '--')).toString('utf8').split('\n')
      const parent = parents.split(' ')[0] ?? ''
      if (!hash || !parent) throw new Error(`${ref} is not a commit with a parent in ${repository}.`)
      return { hash, parent, subject }
    },
    async resolve(ref) {
      if (!ref || ref.startsWith('-') || /[\x00-\x1f\x7f]/.test(ref)) return null
      try {
        return (await git('rev-parse', '--verify', '--quiet', `${ref}^{commit}`)).toString('utf8').trim() || null
      } catch {
        return null
      }
    },
    async mergeBase(commit, ...others) {
      return (await git('merge-base', safeGitRev(commit), ...others.map((other) => safeGitRev(other)))).toString('utf8').trim()
    },
    async contains(newer, older) {
      if (!older || older.startsWith('-') || !newer || newer.startsWith('-') || /[\x00-\x1f\x7f]/.test(older) || /[\x00-\x1f\x7f]/.test(newer)) return false
      return git('merge-base', '--is-ancestor', older, newer).then(() => true, () => false)
    },
    async beforeMergeOf(head, into) {
      if (!head || head.startsWith('-') || !into || into.startsWith('-') || /[\x00-\x1f\x7f]/.test(head) || /[\x00-\x1f\x7f]/.test(into)) return null
      // The oldest merge on the branch's own line that holds `head`: its first parent is where the branch stood before it.
      const merges = (await git('rev-list', '--merges', '--first-parent', '--ancestry-path', '--reverse', `${head}..${into}`, '--').catch(() => Buffer.from(''))).toString('utf8').split('\n').filter(Boolean)
      if (!merges[0]) return null
      return (await git('rev-parse', '--verify', '--quiet', `${merges[0]}^1`).catch(() => Buffer.from(''))).toString('utf8').trim() || null
    },
    async changed(base, head) {
      const fields = (await git('diff', '--no-ext-diff', '--no-textconv', '--name-status', '-M', '-z', safeGitRev(base), safeGitRev(head), '--')).toString('utf8').split('\0')
      const changed: ChangedPath[] = []
      for (let index = 0; index < fields.length - 1; ) {
        const status = fields[index++]!
        if (status.startsWith('R') || status.startsWith('C')) {
          const oldPath = fields[index++]!
          const path = fields[index++]!
          // A copy leaves its source in place, so only the new file changed.
          changed.push(status.startsWith('R') ? { path, oldPath, status: 'renamed' } : { path, status: 'added' })
        } else {
          const path = fields[index++]!
          changed.push({ path, status: status === 'A' ? 'added' : status === 'D' ? 'deleted' : 'modified' })
        }
      }
      return changed
    },
  }
}

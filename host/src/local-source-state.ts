import { execFile } from 'node:child_process'
import { readFileSync, realpathSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { LocalSourceState } from '#shared/protocol/version.ts'

// There is no caller-supplied path or command. Use the same pinned checkout as NewVersion.
const unknown = (): LocalSourceState => ({ localState: 'unknown', observedAt: new Date().toISOString() })
function identity(path: string): string {
  const real = realpathSync(path)
  const stat = statSync(real)
  return `${real}\0${stat.dev}\0${stat.ino}`
}
function checkoutIdentity(repo: string): string | null {
  try {
    const dot = join(repo, '.git')
    const dotStat = statSync(dot)
    const pointer = dotStat.isFile() ? /^gitdir: (.+)$/.exec(readFileSync(dot, 'utf8').trim()) : null
    if (dotStat.isFile() && !pointer) return null
    const gitDir = pointer ? resolve(repo, pointer[1]!) : dot
    return `${identity(repo)}\0${identity(dot)}\0${identity(gitDir)}`
  } catch { return null }
}

const SKIPPED_INDEX_TAG = /^[a-zS] /

export function localSourceObserver(repo: string) {
  const pin = checkoutIdentity(repo)
  return async (): Promise<LocalSourceState> => {
    if (!pin || checkoutIdentity(repo) !== pin) return unknown()
    // No inherited repository/index overrides, lazy fetch, optional locks or external fsmonitor.
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')))
    Object.assign(env, { GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '', GIT_TERMINAL_PROMPT: '0' })
    const git = (args: string[], stdin?: string) => new Promise<string>((done, fail) => {
      const child = execFile('git', ['-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false', ...args], {
        cwd: repo, env, timeout: 5000, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8',
      }, (error, out) => error ? fail(error) : done(out))
      child.stdin?.end(stdin)
    })
    try {
      const revLines = (await git(['rev-parse', '--show-toplevel', '--absolute-git-dir', '--verify', 'HEAD'])).trimEnd().split('\n')
      if (revLines.length !== 3) return unknown()
      const [toplevel, gitDir, headHash] = revLines as [string, string, string]
      if (realpathSync(toplevel) !== realpathSync(repo)) return unknown()
      const head = `${headHash}\n`
      const gitPin = identity(gitDir)

      // One ls-files pass captures tracked paths, gitlink (160000) subprojects, and assume-unchanged/skip-worktree tags.
      const listed = await git(['ls-files', '-v', '--stage', '-z'])
      const paths: string[] = []
      if (listed.length > 0) {
        const entries = listed.split('\0')
        for (let i = 0; i < entries.length; i++) {
          const entry = entries[i]!
          if (!entry) continue
          if (SKIPPED_INDEX_TAG.test(entry)) return unknown()
          if (entry.startsWith('160000 ', 2)) return unknown()
          const tab = entry.indexOf('\t')
          if (tab < 0) return unknown()
          const filePath = entry.slice(tab + 1)
          if (filePath.includes('\uFFFD')) return unknown()
          paths.push(filePath)
        }
      }
      // Git status can invoke external clean filters. Decline to inspect such a configuration.
      if (paths.length > 0) {
        const filesStdin = `${paths.join('\0')}\0`
        const attrs = (await git(['check-attr', '-z', 'filter', '--stdin'], filesStdin)).split('\0')
        for (let i = 2; i < attrs.length; i += 3) {
          const value = attrs[i]
          if (value !== 'unspecified' && value !== 'unset') return unknown()
        }
      }
      const status = await git(['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignore-submodules=none', '--no-renames'])
      if (checkoutIdentity(repo) !== pin || identity(gitDir) !== gitPin || (await git(['rev-parse', '--verify', 'HEAD'])) !== head) return unknown()
      return { localState: status.length ? 'dirty' : 'clean', observedAt: new Date().toISOString() }
    } catch { return unknown() }
  }
}

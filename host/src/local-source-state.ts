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
    const pointer = statSync(dot).isFile() ? /^gitdir: (.+)$/.exec(readFileSync(dot, 'utf8').trim()) : null
    if (statSync(dot).isFile() && !pointer) return null
    const gitDir = pointer ? resolve(repo, pointer[1]) : dot
    return `${identity(repo)}\0${identity(dot)}\0${identity(gitDir)}`
  } catch { return null }
}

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
      if (realpathSync((await git(['rev-parse', '--show-toplevel'])).trim()) !== realpathSync(repo)) return unknown()
      // Git status can invoke external clean filters. Decline to inspect such a configuration.
      const head = await git(['rev-parse', '--verify', 'HEAD'])
      const files = await git(['ls-files', '-z'])
      if (files.includes('\uFFFD')) return unknown()
      const attrs = (await git(['check-attr', '-z', 'filter', '--stdin'], files)).split('\0')
      if (attrs.some((value, i) => i % 3 === 2 && !['unspecified', 'unset'].includes(value))) return unknown()
      // A nested checkout could have its own commands or hide dirt. Do not claim clean.
      if ((await git(['ls-files', '--stage', '-z'])).split('\0').some(line => line.startsWith('160000 '))) return unknown()
      if ((await git(['ls-files', '-v', '-z'])).split('\0').some(line => /^[a-zS] /.test(line))) return unknown()
      const gitDir = (await git(['rev-parse', '--absolute-git-dir'])).trim()
      const gitPin = identity(gitDir)
      const status = await git(['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignore-submodules=none', '--no-renames'])
      if (checkoutIdentity(repo) !== pin || identity(gitDir) !== gitPin || (await git(['rev-parse', '--verify', 'HEAD'])) !== head) return unknown()
      return { localState: status.length ? 'dirty' : 'clean', observedAt: new Date().toISOString() }
    } catch { return unknown() }
  }
}

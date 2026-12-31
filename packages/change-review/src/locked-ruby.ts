import { accessSync, constants, lstatSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'
import { runProgram } from './git.ts'

interface RubySetup {
  env: NodeJS.ProcessEnv
  failure?: { command: string; reason: string; exit_code: number; seconds: number }
}

const RUBY_VERSION = /^(?:ruby-)?(\d+(?:\.\d+){1,2})$/

function isExecutableFile(path: string): boolean {
  try {
    accessSync(path, constants.X_OK)
    return statSync(path).isFile()
  } catch {
    return false
  }
}

function hasUsableBundleInPath(pathValue: string | undefined): boolean {
  const dirs = (pathValue ?? '').split(delimiter).filter(Boolean)
  for (const dir of dirs) {
    // macOS's /usr/bin/bundle is legacy System Ruby 2.6, not a managed project Ruby.
    if (dir === '/usr/bin') return false
    if (isExecutableFile(join(dir, 'bundle'))) return true
  }
  return false
}

/**
 * Resolves a trusted user-installed Ruby bin directory (mise, rbenv, asdf, chruby, Homebrew) for a checkout,
 * matching `.ruby-version` when present. Never executes or resolves binaries from inside `cwd`.
 */
export function rubyBinDir(cwd: string, inheritedPath?: string, home = homedir()): string | undefined {
  const versionFile = join(cwd, '.ruby-version')
  let version: string | null = null
  try {
    if (lstatSync(versionFile, { throwIfNoEntry: false })?.isFile()) {
      const raw = readFileSync(versionFile, 'utf8').trim()
      version = RUBY_VERSION.exec(raw)?.[1] ?? null
    }
  } catch {
    version = null
  }
  const candidates: string[] = []
  if (version) {
    const parts = version.split('.')
    const prefixes = [version, ...(parts.length >= 2 ? [parts.slice(0, 2).join('.')] : []), parts[0]!]
    for (const prefix of prefixes) {
      candidates.push(join(home, '.local', 'share', 'mise', 'installs', 'ruby', prefix, 'bin'))
      candidates.push(join(home, '.rbenv', 'versions', prefix, 'bin'))
      candidates.push(join(home, '.asdf', 'installs', 'ruby', prefix, 'bin'))
      candidates.push(join(home, '.rubies', `ruby-${prefix}`, 'bin'))
    }
  }
  if (!hasUsableBundleInPath(inheritedPath)) {
    candidates.push(
      join(home, '.local', 'share', 'mise', 'installs', 'ruby', 'latest', 'bin'),
      join(home, '.local', 'share', 'mise', 'shims'),
      join(home, '.rbenv', 'shims'),
      join(home, '.asdf', 'shims'),
      '/opt/homebrew/opt/ruby/bin',
      '/usr/local/opt/ruby/bin',
    )
  }
  for (const dir of candidates) {
    if (isExecutableFile(join(dir, 'ruby')) && isExecutableFile(join(dir, 'bundle'))) return dir
  }
  return undefined
}

/** Prepends the resolved Ruby bin directory to `env.PATH` when found and not already first. */
export function withRubyPath(cwd: string, inherited: NodeJS.ProcessEnv, home = homedir()): NodeJS.ProcessEnv {
  const dir = rubyBinDir(cwd, inherited.PATH, home)
  if (!dir) return { ...inherited }
  const current = (inherited.PATH ?? '').split(delimiter).filter(Boolean)
  if (current[0] === dir) return { ...inherited }
  return { ...inherited, PATH: [dir, ...current.filter((entry) => entry !== dir)].join(delimiter) }
}

/** Check installed gems first. Only a local cache may supply missing versions, into a fresh private bundle. */
export async function prepareRuby(cwd: string, scratch: string, inherited: NodeJS.ProcessEnv, timeoutMs: number, signal?: AbortSignal, home = homedir()): Promise<RubySetup> {
  const base = withRubyPath(cwd, inherited, home)
  const env = Object.fromEntries(Object.entries(base).filter(([key]) => !key.startsWith('BUNDLE_')))
  Object.assign(env, {
    BUNDLE_APP_CONFIG: join(scratch, 'config'), BUNDLE_USER_HOME: join(scratch, 'user'), BUNDLE_IGNORE_CONFIG: '1',
    BUNDLE_GEMFILE: join(cwd, 'Gemfile'), BUNDLE_FROZEN: '1', BUNDLE_AUTO_INSTALL: 'false', BUNDLE_PLUGINS: 'false',
    BUNDLE_NO_CACHE: '1', BUNDLE_PATH__SYSTEM: 'true',
  })
  const lock = join(cwd, 'Gemfile.lock')
  const plain = (path: string) => lstatSync(path, { throwIfNoEntry: false })?.isFile()
  const version = plain(lock) && plain(env.BUNDLE_GEMFILE!) && /^BUNDLED WITH\s*\n[ \t]+([\d]+(?:\.[\da-z]+)+)\s*$/m.exec(readFileSync(lock, 'utf8'))?.[1]
  if (!version) return { env, failure: { command: 'Ruby dependency preflight', reason: 'no regular Gemfile and lockfile with a locked Bundler version.', exit_code: 1, seconds: 0 } }
  const bundle = async (args: string[]) => {
    const run = await runProgram('bundle', [`_${version}_`, ...args], { cwd, env, timeoutMs, signal, group: true, maxBytes: 65536, overflow: 'tail' })
    if (run.started && run.code === 0 && !run.timedOut && !run.aborted) return undefined
    return { command: `bundle _${version}_ ${args.join(' ')}`, seconds: run.started ? run.seconds : 0, exit_code: run.started ? run.code : 127,
      reason: run.started ? run.tail.trim().slice(-1000) || 'Bundler could not finish.' : run.reason }
  }
  const missing = await bundle(['check'])
  if (!missing) return { env }
  if (signal?.aborted) return { env, failure: missing }
  delete env.BUNDLE_PATH__SYSTEM
  env.BUNDLE_PATH = join(scratch, 'gems')
  const failure = await bundle(['install', '--local']) ?? await bundle(['check'])
  return { env, failure }
}

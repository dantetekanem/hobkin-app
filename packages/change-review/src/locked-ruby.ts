import { lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { runProgram } from './git.ts'

interface RubySetup {
  env: NodeJS.ProcessEnv
  failure?: { command: string; reason: string; exit_code: number; seconds: number }
}

/** Check installed gems first. Only a local cache may supply missing versions, into a fresh private bundle. */
export async function prepareRuby(cwd: string, scratch: string, inherited: NodeJS.ProcessEnv, timeoutMs: number, signal?: AbortSignal): Promise<RubySetup> {
  const env = Object.fromEntries(Object.entries(inherited).filter(([key]) => !key.startsWith('BUNDLE_')))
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

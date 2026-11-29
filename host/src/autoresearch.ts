import { closeSync, existsSync, openSync, readFileSync, readSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve, sep } from 'node:path'
import { extensionPaths } from 'hobkin/src/cli/pi-extensions.mjs'
import { parseLog } from '#shared/autoresearch/log.ts'
import type { AutoresearchPhase, AutoresearchView } from '#shared/protocol/autoresearch.ts'
import type { DurableHobkins } from 'hobkin/src/cli/application.mjs'
import { Unavailable, type HostHandlers } from './commands.ts'

/**
 * pi-autoresearch as the host meets it (_specs/080-autoresearch): whether Pi would load it for a durable hobkin's folder,
 * and the session in that folder for the page's dashboard. A durable hobkin's Pi loads what Pi would load there
 * (`namingExtensions` in hobkin's `harnesses.mjs`), so the host asks the same question, the same way, and installs or
 * starts nothing to answer it. It reads the session where pi-autoresearch reads it, and changes nothing there.
 */

const PACKAGE = 'pi-autoresearch'

export const AUTORESEARCH_MISSING =
  'Pi does not load pi-autoresearch in this folder, so Autoresearch cannot run. Install it from Settings › Check this Mac, or turn it on in Extensions.'

/** Why an Autoresearch hobkin cannot run in `cwd`, or null when Pi loads pi-autoresearch there. A failed look says so. */
export async function autoresearchMissing(cwd: string, paths: (cwd: string) => Promise<string[]> = extensionPaths): Promise<string | null> {
  try {
    const loaded = await paths(cwd)
    return loaded.some((path) => path.split(sep).includes(PACKAGE)) ? null : AUTORESEARCH_MISSING
  } catch (error) {
    return `hobkin could not read which extensions Pi loads here: ${error instanceof Error ? error.message : String(error)}`
  }
}

/** pi-autoresearch's session files, under `.auto/` or, from before it, flat beside the code (`paths.ts` in pi-autoresearch). */
const SESSION_FILES = {
  log: { current: 'log.jsonl', legacy: 'autoresearch.jsonl' },
  prompt: { current: 'prompt.md', legacy: 'autoresearch.md' },
  ideas: { current: 'ideas.md', legacy: 'autoresearch.ideas.md' },
  checks: { current: 'checks.sh', legacy: 'autoresearch.checks.sh' },
  measure: { current: 'measure.sh', legacy: 'autoresearch.sh' },
  config: { current: 'config.json', legacy: 'autoresearch.config.json' },
} as const
type SessionFile = keyof typeof SESSION_FILES
const AUTO = '.auto'
/** The most of a log the host reads. A session's log is a line a run; pi-autoresearch's own limits stop a loop long before. */
const MOST_LOG_BYTES = 32 * 1024 * 1024
/** How far back a conversation is first read for pi-autoresearch's records. Later reads take only what was added. */
const MOST_FIRST_READ = 64 * 1024 * 1024
const ACTIVATION = 'pi-autoresearch.activation'

const exists = (path: string) => existsSync(path)

/** Where pi-autoresearch keeps one of its files in `dir`: under `.auto/` once anything is there, else a legacy file that is there. */
function sessionPath(dir: string, kind: SessionFile): string {
  const current = join(dir, AUTO, SESSION_FILES[kind].current)
  const layout = Object.values(SESSION_FILES).some(({ current: name }) => exists(join(dir, AUTO, name))) || exists(join(dir, AUTO, 'hooks'))
  if (layout) return current
  const legacy = join(dir, SESSION_FILES[kind].legacy)
  return exists(legacy) ? legacy : current
}

const canonical = (path: string) => {
  try {
    return realpathSync.native(path)
  } catch {
    return resolve(path)
  }
}

const withTilde = (path: string, home: string) => (path === home ? '~' : path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path)

/** The folder pi-autoresearch works in for `cwd`: `.auto/config.json`'s `workingDir`, absolute or from `cwd`, or `cwd`. */
function workDirOf(cwd: string): string {
  try {
    const config = JSON.parse(readFileSync(sessionPath(cwd, 'config'), 'utf8')) as { workingDir?: unknown }
    if (typeof config.workingDir === 'string' && config.workingDir) return isAbsolute(config.workingDir) ? config.workingDir : resolve(cwd, config.workingDir)
  } catch {
    // No config, or one pi-autoresearch would not read either.
  }
  return cwd
}

interface Activation {
  active: boolean
  paused: boolean
}

/**
 * What pi-autoresearch last recorded in each conversation, by the folder it worked in, read as the conversation grows: a
 * conversation file only grows, so each read takes only what was added since, and a shorter one is read again.
 */
const recorded = new Map<string, { size: number; carry: string; byFolder: Map<string, Activation> }>()

function recordsOf(conversation: string): Map<string, Activation> {
  let size: number
  try {
    size = statSync(conversation).size
  } catch {
    recorded.delete(conversation)
    return new Map()
  }
  let seen = recorded.get(conversation)
  if (!seen || size < seen.size) {
    seen = { size: Math.max(0, size - MOST_FIRST_READ), carry: '', byFolder: new Map() }
    recorded.set(conversation, seen)
  }
  if (size === seen.size) return seen.byFolder
  const file = openSync(conversation, 'r')
  let added: string
  try {
    const bytes = Buffer.alloc(size - seen.size)
    const read = readSync(file, bytes, 0, bytes.length, seen.size)
    added = bytes.subarray(0, read).toString('utf8')
    seen.size += read
  } finally {
    closeSync(file)
  }
  const lines = (seen.carry + added).split('\n')
  seen.carry = lines.pop() ?? ''
  for (const line of lines) {
    if (!line.includes(ACTIVATION)) continue
    try {
      const entry = JSON.parse(line) as { type?: unknown; customType?: unknown; data?: { workDir?: unknown; active?: unknown; paused?: unknown } }
      if (entry.type !== 'custom' || entry.customType !== ACTIVATION || typeof entry.data?.workDir !== 'string') continue
      seen.byFolder.set(canonical(entry.data.workDir), { active: entry.data.active === true, paused: entry.data.paused === true })
    } catch {
      // A line that is not one of its records.
    }
  }
  return seen.byFolder
}

/** On, paused or off, as pi-autoresearch decides it when the conversation starts (`shouldAutoActivateAutoresearch`). */
function phaseOf(last: Activation | undefined, ownFolder: boolean): AutoresearchPhase {
  if (!last) return ownFolder ? 'on' : 'off'
  if (last.active) return 'on'
  return last.paused ? 'paused' : 'off'
}

/**
 * The autoresearch session in a durable hobkin's folder, for its page's dashboard, or null when there is none: its log and
 * playbook in the folder pi-autoresearch works in, and whether the loop is on, paused or off by what it last recorded in
 * the hobkin's conversation. Only reads, and only what pi-autoresearch itself reads.
 */
export async function readAutoresearch(cwd: string, conversation: string, { home = homedir() }: { home?: string } = {}): Promise<AutoresearchView | null> {
  const workDir = workDirOf(cwd)
  const shown = withTilde(workDir, home)
  if (workDir !== cwd && !existsSync(workDir)) {
    return { workDir: shown, phase: 'off', playbook: false, log: null, problem: `workingDir ${shown} (from .auto/config.json) does not exist.` }
  }
  const logFile = sessionPath(workDir, 'log')
  const playbook = exists(sessionPath(workDir, 'prompt'))
  const hasLog = exists(logFile)
  if (!hasLog && !playbook) return null

  const phase = phaseOf(recordsOf(conversation).get(canonical(workDir)), canonical(workDir) === canonical(cwd))
  if (!hasLog) return { workDir: shown, phase, playbook, log: null, problem: null }
  try {
    const size = statSync(logFile).size
    if (size > MOST_LOG_BYTES) return { workDir: shown, phase, playbook, log: null, problem: `The session log is ${Math.round(size / 1048576)} MB, more than hobkin reads.` }
    return { workDir: shown, phase, playbook, log: parseLog(readFileSync(logFile, 'utf8')), problem: null }
  } catch (error) {
    return { workDir: shown, phase, playbook, log: null, problem: `hobkin could not read the session log: ${error instanceof Error ? error.message : String(error)}` }
  }
}

export interface AutoresearchSeat {
  /** hobkin's application. Throws, with the reason, while hobkin is not open in this host. */
  app: () => { hobkins?: DurableHobkins }
  /** hobkin's data folder, where each durable hobkin keeps its conversation (`hobkins/<id>.jsonl`). */
  data: () => string
  home?: string
}

/**
 * `autoresearch.read`: the session in a durable hobkin's folder, found from hobkin's own record of the hobkin, never from
 * what the window says. A hobkin on Claude Code runs no Pi extension, so it has none.
 */
export function autoresearchHandlers({ app, data, home }: AutoresearchSeat): Pick<HostHandlers, 'autoresearch.read'> {
  return {
    'autoresearch.read': async ({ id }) => {
      const hobkins = app().hobkins
      if (!hobkins) throw new Unavailable('This hobkin does not have durable hobkins yet. Restart the app to load them.')
      let hobkin
      try {
        hobkin = (await hobkins.read(id)).hobkin
      } catch (error) {
        throw new Unavailable(error instanceof Error ? error.message : String(error))
      }
      if (hobkin.engine.kind === 'claude') return null
      return readAutoresearch(hobkin.cwd, join(data(), 'hobkins', `${id}.jsonl`), home === undefined ? {} : { home })
    },
  }
}

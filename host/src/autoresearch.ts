import { closeSync, existsSync, openSync, readFileSync, readSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve, sep } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { extensionPaths } from 'hobkin/src/cli/pi-extensions.mjs'
import { parseLog } from '#shared/autoresearch/log.ts'
import { hobkinSessionName } from '#shared/protocol/hobkins.ts'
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

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null

/** Why an Autoresearch hobkin cannot run in `cwd`, or null when Pi loads pi-autoresearch there. A failed look says so. */
export async function autoresearchMissing(cwd: string, paths: (cwd: string) => Promise<string[]> = extensionPaths): Promise<string | null> {
  let loaded: string[]
  try {
    loaded = await paths(cwd)
  } catch (error) {
    return `hobkin could not read which extensions Pi loads here: ${messageOf(error)}`
  }

  const fromThePackage = loaded.some((path) => path.split(sep).includes(PACKAGE))
  return fromThePackage ? null : AUTORESEARCH_MISSING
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

/** Once any of its files or its hooks are under `.auto/`, pi-autoresearch keeps every file there. */
function usesAutoFolder(dir: string): boolean {
  const anyFile = Object.values(SESSION_FILES).some(({ current }) => existsSync(join(dir, AUTO, current)))
  return anyFile || existsSync(join(dir, AUTO, 'hooks'))
}

/** Where pi-autoresearch keeps one of its files in `dir`: under `.auto/`, or a legacy file that is there. */
function sessionPath(dir: string, kind: SessionFile): string {
  const current = join(dir, AUTO, SESSION_FILES[kind].current)
  if (usesAutoFolder(dir)) return current

  const legacy = join(dir, SESSION_FILES[kind].legacy)
  return existsSync(legacy) ? legacy : current
}

function canonical(path: string): string {
  try {
    return realpathSync.native(path)
  } catch {
    return resolve(path)
  }
}

function withTilde(path: string, home: string): string {
  if (path === home) return '~'
  if (path.startsWith(`${home}/`)) return `~${path.slice(home.length)}`
  return path
}

/** The folder pi-autoresearch works in for `cwd`: `.auto/config.json`'s `workingDir`, absolute or from `cwd`, or `cwd`. */
function workDirOf(cwd: string): string {
  let config: unknown
  try {
    config = JSON.parse(readFileSync(sessionPath(cwd, 'config'), 'utf8'))
  } catch {
    // No config, or one pi-autoresearch would not read either.
    return cwd
  }

  const workingDir = isRecord(config) ? config.workingDir : undefined
  if (typeof workingDir !== 'string' || !workingDir) return cwd
  return isAbsolute(workingDir) ? workingDir : resolve(cwd, workingDir)
}

interface Activation {
  active: boolean
  paused: boolean
}

/** One of pi-autoresearch's records in a conversation (`recordAutoresearchActivation`): its folder and what it decided. */
function activationOf(line: string): { workDir: string; activation: Activation } | null {
  let entry: unknown
  try {
    entry = JSON.parse(line)
  } catch {
    return null
  }

  if (!isRecord(entry) || entry.type !== 'custom' || entry.customType !== ACTIVATION) return null
  const { data } = entry
  if (!isRecord(data) || typeof data.workDir !== 'string') return null
  return {
    workDir: data.workDir,
    activation: { active: data.active === true, paused: data.paused === true },
  }
}

/**
 * A conversation as far as it has been read: how much of the file, the line it ended in, the decoder that holds a character
 * split across two reads, and the last record by folder.
 */
interface ReadSoFar {
  size: number
  carry: string
  decoder: StringDecoder
  byFolder: Map<string, Activation>
}

/**
 * What pi-autoresearch last recorded in each conversation, by the folder it worked in, read as the conversation grows: a
 * conversation file only grows, so each read takes only what was added since, and a shorter one is read again.
 */
const recorded = new Map<string, ReadSoFar>()

/** The bytes added to a file since `from`, up to `size`. */
function addedBytes(file: string, from: number, size: number): Buffer {
  const descriptor = openSync(file, 'r')
  try {
    const bytes = Buffer.alloc(size - from)
    const read = readSync(descriptor, bytes, 0, bytes.length, from)
    return bytes.subarray(0, read)
  } finally {
    closeSync(descriptor)
  }
}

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
    seen = { size: Math.max(0, size - MOST_FIRST_READ), carry: '', decoder: new StringDecoder('utf8'), byFolder: new Map() }
    recorded.set(conversation, seen)
  }
  if (size === seen.size) return seen.byFolder

  const added = addedBytes(conversation, seen.size, size)
  seen.size += added.length
  const lines = (seen.carry + seen.decoder.write(added)).split('\n')
  // The last line may still be being written. It is read with what comes next.
  seen.carry = lines.pop() ?? ''
  for (const line of lines) {
    const record = line.includes(ACTIVATION) ? activationOf(line) : null
    if (record) seen.byFolder.set(canonical(record.workDir), record.activation)
  }
  return seen.byFolder
}

/** On, paused or off, as pi-autoresearch decides it when the conversation starts (`shouldAutoActivateAutoresearch`). */
function phaseOf(last: Activation | undefined, ownFolder: boolean): AutoresearchPhase {
  if (!last) return ownFolder ? 'on' : 'off'
  if (last.active) return 'on'
  return last.paused ? 'paused' : 'off'
}

/** The session's log, or why it was not read. */
function logOf(file: string): Pick<AutoresearchView, 'log' | 'problem'> {
  try {
    const size = statSync(file).size
    if (size > MOST_LOG_BYTES) {
      return { log: null, problem: `The session log is ${Math.round(size / 1048576)} MB, more than hobkin reads.` }
    }
    return { log: parseLog(readFileSync(file, 'utf8')), problem: null }
  } catch (error) {
    return { log: null, problem: `hobkin could not read the session log: ${messageOf(error)}` }
  }
}

/**
 * The autoresearch session in a durable hobkin's folder, for its page's dashboard, or null when there is none: its log and
 * playbook in the folder pi-autoresearch works in, and whether the loop is on, paused or off by what it last recorded in
 * the hobkin's conversation. Only reads, and only what pi-autoresearch itself reads.
 */
export async function readAutoresearch(
  cwd: string,
  conversation: string,
  { home = homedir() }: { home?: string } = {},
): Promise<AutoresearchView | null> {
  const workDir = workDirOf(cwd)
  const shown = withTilde(workDir, home)
  if (workDir !== cwd && !existsSync(workDir)) {
    return {
      workDir: shown,
      phase: 'off',
      playbook: false,
      log: null,
      problem: `workingDir ${shown} (from .auto/config.json) does not exist.`,
    }
  }

  const logFile = sessionPath(workDir, 'log')
  const hasLog = existsSync(logFile)
  const playbook = existsSync(sessionPath(workDir, 'prompt'))
  if (!hasLog && !playbook) return null

  const lastRecord = recordsOf(conversation).get(canonical(workDir))
  const phase = phaseOf(lastRecord, canonical(workDir) === canonical(cwd))
  const read = hasLog ? logOf(logFile) : { log: null, problem: null }
  return { workDir: shown, phase, playbook, ...read }
}

export interface AutoresearchSeat {
  /** hobkin's application. Throws, with the reason, while hobkin is not open in this host. */
  app: () => { hobkins?: DurableHobkins }
  /** Hobkin's data folder; a local chat's sessions live under `hobkins/`. */
  data: () => string
  home?: string
}

/** A durable hobkin as hobkin's runtime has it, with its refusal told as the command's reason. */
async function summaryOf(hobkins: DurableHobkins, id: string) {
  try {
    return (await hobkins.read(id)).hobkin
  } catch (error) {
    throw new Unavailable(messageOf(error))
  }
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

      const hobkin = await summaryOf(hobkins, id)
      if (hobkin.machine || hobkin.engine.kind === 'claude') return null
      if (hobkin.mode === 'autoresearch' && canonical(hobkin.cwd) === canonical(home ?? homedir())) {
        return { workDir: '~', phase: 'off', homeDiscussion: true, playbook: false, log: null, problem: null }
      }

      const name = hobkinSessionName(id, hobkin.projectSessionTurn)
      if (!name) throw new Unavailable('This chat has no valid local project session.')
      const conversation = join(data(), 'hobkins', name)
      return readAutoresearch(hobkin.cwd, conversation, home === undefined ? {} : { home })
    },
  }
}

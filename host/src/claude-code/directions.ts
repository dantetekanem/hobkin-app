import { readFileSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

function readDirectionsTemplate(file: URL): { base: string; marked: Map<string, string> } {
  const text = readFileSync(file, 'utf8')
  const [base = '', ...parts] = text.split(/^<!-- (.+) -->\n/m)
  const marked = new Map<string, string>()
  for (let index = 0; index < parts.length; index += 2) {
    marked.set(parts[index]!, parts[index + 1]!.trim())
  }
  return { base: base.trim(), marked }
}

const CLAUDE_TEMPLATE = readDirectionsTemplate(new URL('./directions.md', import.meta.url))
export const claudeNote = (nativeBrowser = false): string =>
  CLAUDE_TEMPLATE.base.replace('{{browser}}', CLAUDE_TEMPLATE.marked.get(nativeBrowser ? 'browser:native' : 'browser:default') ?? '')

// The cap Hobkin keeps on its own AGENTS.md. A larger file is not shared.
const MOST_PI_BYTES = 65536
// The one file Pi takes from its folder, in Pi's order (`loadContextFileFromDir` in Pi's resource-loader).
const PI_CONTEXT_NAMES = ['AGENTS.override.md', 'AGENTS.md', 'AGENTS.MD', 'CLAUDE.md', 'CLAUDE.MD']

/** The file Pi takes from its folder as the user's own directions, a linked one included, or null when there is none. */
function piContextFile(agentDir: string): string | null {
  for (const name of PI_CONTEXT_NAMES) {
    const file = join(agentDir, name)
    try {
      if (statSync(file).isFile()) return file
    } catch {
      // Missing or unreadable: Pi goes on to the next name too.
    }
  }
  return null
}

/**
 * Pi's own AGENTS.md in its folder, as Pi reads it, without a byte-order mark. Empty when there is none, or when it is
 * not a regular file, cannot be read or is over 64 KiB.
 */
export function readPiAgentsDirections(agentDir: string): string {
  const file = piContextFile(agentDir)
  if (!file) return ''
  try {
    if (statSync(file).size > MOST_PI_BYTES) return ''
    const bytes = readFileSync(file)
    return bytes.length > MOST_PI_BYTES ? '' : bytes.toString('utf8').replace(/^﻿/, '')
  } catch {
    return ''
  }
}

const realOrSame = (path: string) => {
  try {
    return realpathSync(path)
  } catch {
    return path
  }
}

/** Whether the user's Claude Code memory imports `file` with an `@` path, which Claude Code reads outside code blocks and code spans. */
function claudeImports(memory: string, file: string, home: string): boolean {
  let text: string
  try {
    if (statSync(memory).size > MOST_PI_BYTES) return false
    text = readFileSync(memory, 'utf8')
  } catch {
    return false
  }
  const prose = text.replace(/^(`{3,}|~{3,})[^\n]*\n[\s\S]*?^\1[^\n]*$/gm, '').replace(/`[^`\n]*`/g, '')
  const wanted = realOrSame(file)
  for (const [, path = ''] of prose.matchAll(/(?:^|\s)@(\S+)/g)) {
    const imported = path.startsWith('~/') ? join(home, path.slice(2)) : resolve(dirname(memory), path)
    if (realOrSame(imported) === wanted) return true
  }
  return false
}

export interface SharedPiDirectionsOptions {
  /** Pi's folder. Hobkin names it only for the real home (`usersFolders`), so a test or development home never reads ~/.pi/agent. */
  agentDir?: string | null
  /** The user's Claude Code memory, which may import Pi's file itself. */
  claudeMemory?: string
  /** The folder `~` stands for in an import. */
  home?: string
}
/**
 * Pi's AGENTS.md for a run on Claude Code, or nothing when the run has it already: Claude Code loads the file itself when
 * the user's Claude Code memory imports it. Hobkin copies none of Pi's rules into its own AGENTS.md, so this is how a run
 * on Claude Code gets them otherwise.
 */
export function sharedPiDirections({
  agentDir,
  claudeMemory = join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'CLAUDE.md'),
  home = homedir(),
}: SharedPiDirectionsOptions): string {
  if (!agentDir) return ''
  const file = piContextFile(agentDir)
  if (!file || claudeImports(claudeMemory, file, home)) return ''
  return readPiAgentsDirections(agentDir)
}

/** A run's own directions, then Pi's AGENTS.md under a heading of its own when there is any. */
export function withSharedPi(own: string, shared: string): string {
  const pi = shared.trim()
  return pi ? `${own}\n\n## Shared Pi Directions\n\n${pi}` : own
}

/**
 * What a run on Claude Code is told: how running there differs, then the directions Hobkin gives a Pi run of the same
 * purpose. `workDirections` is Hobkin's own (`harnesses.mjs`); a run with no purpose gets Hobkin's background directions.
 * `shared`, read for each run, gives Pi's AGENTS.md when the run would otherwise lack its rules (`sharedPiDirections`),
 * which go last under a heading of their own.
 */
export const claudeDirections =
  (
    workDirections: (purpose: string, build?: { buildParts?: string[]; workAbout?: string[] }) => string,
    background: string | (() => string),
    shared: () => string = () => '',
    nativeBrowser: () => boolean = () => false,
  ) =>
  (purpose: string | undefined, build?: { buildParts?: string[]; workAbout?: string[] }): string => {
    const body = purpose ? workDirections(purpose, build) : typeof background === 'function' ? background() : background
    return withSharedPi(`${claudeNote(nativeBrowser())}\n\n${body}`, shared())
  }

/** The paragraphs `schedules.md` gives only some runs, each after a line `<!-- name -->`. */
type MarkedParagraph = 'session' | 'durable' | 'wakes only' | 'background'

/**
 * `hobkin schedule` for a run on Claude Code (056-agent-schedules): what every such run is told, and the marked
 * paragraphs by name.
 */
function readScheduleNote(): { common: string; marked: Map<string, string> } {
  const text = readFileSync(new URL('./schedules.md', import.meta.url), 'utf8')
  // Splitting on a capturing pattern keeps each name: the common part, then a name and its paragraph, and so on.
  const [common = '', ...namesAndParagraphs] = text.split(/^<!-- (.+) -->\n/m)

  const marked = new Map<string, string>()
  for (let index = 0; index < namesAndParagraphs.length; index += 2) {
    marked.set(namesAndParagraphs[index]!, namesAndParagraphs[index + 1]!.trim())
  }
  return { common: common.trim(), marked }
}

const SCHEDULE_NOTE = readScheduleNote()

/**
 * How a run that got a token for `hobkin schedule` uses it: a session run's schedules end with its turn, a durable
 * Hobkin's wake its next one, and a run Hobkin may run no command for schedules plain wakes only.
 */
export function scheduleDirections({ durable, commands }: { durable: boolean; commands: boolean }): string {
  const names: MarkedParagraph[] = [durable ? 'durable' : 'session']
  names.push(commands ? 'background' : 'wakes only')

  const paragraphs = names.map((name) => SCHEDULE_NOTE.marked.get(name) ?? '')
  return [SCHEDULE_NOTE.common, ...paragraphs].join('\n\n')
}

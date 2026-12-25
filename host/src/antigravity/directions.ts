import { readFileSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { readPiAgentsDirections, scheduleDirections, withSharedPi } from '../claude-code/directions.ts'

export { scheduleDirections, withSharedPi }

function readDirectionsTemplate(file: URL): { base: string; marked: Map<string, string> } {
  const text = readFileSync(file, 'utf8')
  const [base = '', ...parts] = text.split(/^<!-- (.+) -->\n/m)
  const marked = new Map<string, string>()
  for (let index = 0; index < parts.length; index += 2) {
    marked.set(parts[index]!, parts[index + 1]!.trim())
  }
  return { base: base.trim(), marked }
}

const ANTIGRAVITY_TEMPLATE = readDirectionsTemplate(new URL('./directions.md', import.meta.url))
export const antigravityNote = (nativeBrowser = false): string =>
  ANTIGRAVITY_TEMPLATE.base.replace('{{browser}}', ANTIGRAVITY_TEMPLATE.marked.get(nativeBrowser ? 'browser:native' : 'browser:default') ?? '')
const PI_CONTEXT_NAMES = ['AGENTS.override.md', 'AGENTS.md', 'AGENTS.MD', 'CLAUDE.md', 'CLAUDE.MD']

function realOrSame(path: string): string {
  try {
    return realpathSync(path)
  } catch {
    return path
  }
}

function piContextFile(agentDir: string): string | null {
  for (const name of PI_CONTEXT_NAMES) {
    const file = join(agentDir, name)
    try {
      if (statSync(file).isFile()) return file
    } catch {
      // Missing or unreadable.
    }
  }
  return null
}

export interface SharedPiForAntigravityOptions {
  agentDir?: string | null
  geminiDir?: string
}

/**
 * Pi's AGENTS.md for a run on Antigravity CLI, or nothing if Antigravity already loads the same file
 * via `~/.gemini/GEMINI.md` or `~/.gemini/config/rules/`.
 */
export function sharedPiDirectionsForAntigravity({
  agentDir,
  geminiDir = join(homedir(), '.gemini'),
}: SharedPiForAntigravityOptions): string {
  if (!agentDir) return ''
  const file = piContextFile(agentDir)
  if (!file) return ''
  const wanted = realOrSame(file)
  const candidates = [
    join(geminiDir, 'GEMINI.md'),
    join(geminiDir, 'AGENTS.md'),
    join(geminiDir, 'config', 'rules', 'AGENTS.md'),
  ]
  if (candidates.some((candidate) => {
    try {
      return statSync(candidate).isFile() && realOrSame(candidate) === wanted
    } catch {
      return false
    }
  })) {
    return ''
  }
  return readPiAgentsDirections(agentDir)
}

/**
 * Combines Antigravity's adapter note, Hobkin's own directions, optional shared Pi AGENTS.md, and
 * optional Hobkin & Pi skills into one prompt-cache-stable directions string.
 */
export function withAntigravityDirections(own: string, shared = '', skills = '', nativeBrowser = false): string {
  const note = antigravityNote(nativeBrowser)
  const trimmedOwn = own.trim()
  const base = trimmedOwn.startsWith('# Running on Antigravity CLI')
    ? trimmedOwn
    : trimmedOwn
      ? `${note}\n\n${trimmedOwn}`
      : note
  const withPi = withSharedPi(base, shared)
  const trimmedSkills = skills.trim()
  return trimmedSkills ? `${withPi}\n\n${trimmedSkills}` : withPi
}

/**
 * What a run on Antigravity CLI is told: how running there differs, then the directions hobkin gives a Pi run
 * of the same purpose, plus Pi's shared AGENTS.md and Hobkin & Pi skills when available.
 */
export const antigravityDirections =
  (
    workDirections: (purpose: string, build?: { buildParts?: string[]; workAbout?: string[] }) => string,
    background: string | (() => string),
    shared: () => string = () => '',
    skills: () => string = () => '',
    nativeBrowser: () => boolean = () => false,
  ) =>
  (purpose: string | undefined, build?: { buildParts?: string[]; workAbout?: string[] }): string => {
    const body = purpose ? workDirections(purpose, build) : typeof background === 'function' ? background() : background
    return withAntigravityDirections(body, shared(), skills(), nativeBrowser())
  }

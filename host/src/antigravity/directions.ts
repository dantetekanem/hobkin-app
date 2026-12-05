import { readFileSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { readPiAgentsDirections, scheduleDirections, withSharedPi } from '../claude-code/directions.ts'

export { scheduleDirections, withSharedPi }

const NOTE = readFileSync(new URL('./directions.md', import.meta.url), 'utf8').trim()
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
export function withAntigravityDirections(own: string, shared = '', skills = ''): string {
  const trimmedOwn = own.trim()
  const base = trimmedOwn.startsWith('# Running on Antigravity CLI')
    ? trimmedOwn
    : trimmedOwn
      ? `${NOTE}\n\n${trimmedOwn}`
      : NOTE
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
    workDirections: (purpose: string) => string,
    background: string,
    shared: () => string = () => '',
    skills: () => string = () => '',
  ) =>
  (purpose: string | undefined): string =>
    withAntigravityDirections(purpose ? workDirections(purpose) : background, shared(), skills())

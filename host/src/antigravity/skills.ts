import { closeSync, openSync, readdirSync, readFileSync, readSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, relative, sep } from 'node:path'
import { shortened } from 'hobkin/src/cli/skill-descriptions.mjs'
import { hobkinSkills, SHIPPED_SKILLS } from 'hobkin/src/cli/skills-extension.mjs'

/**
 * Discovers Hobkin's shipped/picked skills and enabled personal Pi skills so Antigravity CLI (`agy acp`)
 * inherits the full skill library alongside its native `~/.agents/skills` and built-in skills.
 *
 * Output is sorted deterministically and sent only on fresh `session/new` so prompt caching stays intact.
 */

export interface AntigravitySkillsOptions {
  /** Hobkin's data root (for `<root>/skills/*`). */
  root?: string | null
  /** User's Pi agent dir (e.g. `~/.pi/agent`). Pass null/undefined for non-real homes so tests stay isolated. */
  agentDir?: string | null
  /** User's home folder, used to skip skills already loaded natively by `agy` from `~/.agents/skills/`. */
  home?: string
  /** Override Hobkin's shipped `SKILL.md` paths (used in tests). */
  shipped?: readonly string[]
  /** Maximum UTF-8 byte budget for the formatted section (default 20 KiB). */
  maxBytes?: number
}

interface DiscoveredSkill {
  name: string
  path: string
  realPath: string
  description: string
}

const DEFAULT_MAX_BYTES = 20_480
const MAX_FRONTMATTER_READ = 8192
const MAX_DESC_CHARS = 140
const MAX_WALK_DEPTH = 4
// `durable.md` explicitly tells durable hobkins never to load the external `hobkin` skill.
const ALWAYS_EXCLUDED_NAMES = new Set(['hobkin'])

const realOrSame = (path: string): string => {
  try {
    return realpathSync(path)
  } catch {
    return path
  }
}

const isDir = (path: string): boolean => {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

const isFile = (path: string): boolean => {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}

const oneLine = (value: string): string => value.replace(/[\x00-\x1f\x7f\s]+/g, ' ').trim()

const clipDescription = (value: string): string => shortened(oneLine(value), MAX_DESC_CHARS)

function unquote(value: string): string {
  const trimmed = value.trim()
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    return trimmed.slice(1, -1).trim()
  }
  return trimmed
}

function readHead(file: string): string {
  let fd: number | undefined
  try {
    fd = openSync(file, 'r')
    const buf = Buffer.alloc(MAX_FRONTMATTER_READ)
    const n = readSync(fd, buf, 0, buf.length, 0)
    return buf.subarray(0, n).toString('utf8').replace(/^\uFEFF/, '')
  } catch {
    return ''
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd)
      } catch {
        // Ignored.
      }
    }
  }
}

interface ParsedSkillMeta {
  name: string
  description: string
  disableModelInvocation: boolean
}

function parseSkillMeta(file: string): ParsedSkillMeta {
  const fallbackName = basename(dirname(file))
  const text = readHead(file)
  if (!text) return { name: fallbackName, description: '', disableModelInvocation: false }

  let name = ''
  let description = ''
  let disableModelInvocation = false
  let body = text

  const fmMatch = text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)
  if (fmMatch) {
    const rawFm = fmMatch[1] ?? ''
    body = text.slice(fmMatch[0].length)
    const lines = rawFm.split(/\r?\n/)
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!
      const kv = line.match(/^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/)
      if (!kv) continue
      const key = kv[1]!.toLowerCase()
      const rest = kv[2]!.trim()

      if (key === 'name' && rest) {
        name = unquote(rest)
      } else if (key === 'disable-model-invocation') {
        disableModelInvocation = unquote(rest).toLowerCase() === 'true'
      } else if (key === 'description') {
        if (rest === '>' || rest === '|' || rest === '>-' || rest === '|-' || rest === '') {
          const collected: string[] = []
          while (i + 1 < lines.length && /^[ \t]+/.test(lines[i + 1]!)) {
            i++
            collected.push(lines[i]!.trim())
          }
          description = collected.join(' ')
        } else {
          description = unquote(rest)
        }
      }
    }
  }

  if (!description) {
    const first = body
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line && !line.startsWith('#') && !line.startsWith('```') && !line.startsWith('---'))
    if (first) description = first
  }

  return {
    name: oneLine(name) || fallbackName,
    description: clipDescription(description),
    disableModelInvocation,
  }
}

/** Reads `-skills/...` disabled entries from `<agentDir>/settings.json`. */
function readDisabledPiSkills(agentDir: string): Set<string> {
  const disabled = new Set<string>()
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(agentDir, 'settings.json'), 'utf8'))
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return disabled
    const skills = (parsed as { skills?: unknown }).skills
    if (!Array.isArray(skills)) return disabled
    for (const entry of skills) {
      if (typeof entry !== 'string' || !entry.startsWith('-')) continue
      const rel = entry.slice(1).replaceAll('\\', '/').replace(/^\.\//, '').replace(/\/+$/, '')
      if (rel) disabled.add(rel)
    }
  } catch {
    // Missing or invalid settings.json -> nothing explicitly disabled.
  }
  return disabled
}

function isDisabled(relFile: string, disabled: ReadonlySet<string>): boolean {
  if (disabled.size === 0) return false
  if (disabled.has(relFile)) return true
  let dir = dirname(relFile)
  while (dir && dir !== '.' && dir !== '/') {
    if (disabled.has(dir)) return true
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return false
}

/** Recursively walks a skills root (following symlinked folders safely) collecting `SKILL.md` paths. */
function collectSkillFiles(rootDir: string): string[] {
  if (!isDir(rootDir)) return []
  const files: string[] = []
  const visitedDirs = new Set<string>()

  const walk = (dir: string, depth: number) => {
    if (depth > MAX_WALK_DEPTH) return
    const real = realOrSame(dir)
    if (visitedDirs.has(real)) return
    visitedDirs.add(real)

    let entries: string[]
    try {
      entries = readdirSync(dir).sort()
    } catch {
      return
    }

    for (const entry of entries) {
      if (entry.startsWith('.') || entry === 'node_modules') continue
      const full = join(dir, entry)
      if (!isDir(full)) continue
      const skillFile = join(full, 'SKILL.md')
      if (isFile(skillFile)) {
        files.push(skillFile)
      } else {
        walk(full, depth + 1)
      }
    }
  }

  walk(rootDir, 0)
  return files
}

/** Collects skill names and realpaths that Antigravity already loads natively from `~/.agents/skills/`. */
function nativeAntigravitySkills(home: string): { names: Set<string>; realPaths: Set<string> } {
  const names = new Set<string>()
  const realPaths = new Set<string>()
  const dirs = [
    join(home, '.agents', 'skills'),
    join(home, '.gemini', 'antigravity-cli', 'builtin', 'skills'),
  ]
  for (const dir of dirs) {
    for (const file of collectSkillFiles(dir)) {
      realPaths.add(realOrSame(file))
      const meta = parseSkillMeta(file)
      if (meta.name) names.add(meta.name.toLowerCase())
    }
  }
  return { names, realPaths }
}

/**
 * Builds the `## Hobkin & Pi Skills` markdown section for Antigravity CLI runs, listing Hobkin's shipped & picked
 * skills plus enabled personal Pi skills not already loaded natively by `agy`. Returns `''` when none apply.
 */
export function antigravitySkillsSection({
  root,
  agentDir,
  home = homedir(),
  shipped,
  maxBytes = DEFAULT_MAX_BYTES,
}: AntigravitySkillsOptions): string {
  const native = nativeAntigravitySkills(home)
  const seenNames = new Set<string>()
  const seenRealPaths = new Set<string>()
  const discovered: DiscoveredSkill[] = []

  const consider = (file: string) => {
    if (!isFile(file)) return
    const realPath = realOrSame(file)
    if (native.realPaths.has(realPath) || seenRealPaths.has(realPath)) return
    const meta = parseSkillMeta(file)
    if (meta.disableModelInvocation) return
    const key = meta.name.toLowerCase()
    if (!key || ALWAYS_EXCLUDED_NAMES.has(key) || native.names.has(key) || seenNames.has(key)) return
    seenRealPaths.add(realPath)
    seenNames.add(key)
    discovered.push({
      name: meta.name,
      path: file,
      realPath,
      description: meta.description,
    })
  }

  // 1. Hobkin's shipped skills and `<root>/skills/*` picks.
  const hobkinFiles = shipped !== undefined
    ? [...shipped, ...(root ? collectSkillFiles(join(root, 'skills')) : [])]
    : [...(root ? hobkinSkills(root) : SHIPPED_SKILLS)]
  for (const file of hobkinFiles) consider(file)

  // 2. Enabled personal Pi skills from `<agentDir>/skills/`.
  if (agentDir) {
    const disabled = readDisabledPiSkills(agentDir)
    const piSkillsRoot = join(agentDir, 'skills')
    for (const file of collectSkillFiles(piSkillsRoot)) {
      const rel = relative(agentDir, file).split(sep).join('/')
      if (isDisabled(rel, disabled)) continue
      consider(file)
    }
  }

  if (discovered.length === 0) return ''

  discovered.sort((a, b) => a.name.localeCompare(b.name) || a.path.localeCompare(b.path))

  // Most skills are folders of the user's Pi skills, so that folder is said once.
  const piSkills = agentDir ? join(agentDir, 'skills') : null
  const placed = (skill: DiscoveredSkill): boolean => piSkills !== null && skill.path === join(piSkills, skill.name, 'SKILL.md')
  const header = [
    '## Hobkin & Pi Skills',
    '',
    'Additional skills inherited from Hobkin and Pi. When a skill below matches the task, read its `SKILL.md` with `read_file` before proceeding.'
      + (piSkills && discovered.some(placed) ? ` A skill with no path beside its name is \`${join(piSkills, '<name>', 'SKILL.md')}\`:` : ''),
    '',
  ].join('\n')

  const lines: string[] = [header]
  let bytes = Buffer.byteLength(header, 'utf8')
  for (const skill of discovered) {
    const name = placed(skill) ? skill.name : `${skill.name} (${skill.path})`
    const line = skill.description ? `- ${name}: ${skill.description}\n` : `- ${name}\n`
    const lineBytes = Buffer.byteLength(line, 'utf8')
    if (bytes + lineBytes > maxBytes) break
    lines.push(line)
    bytes += lineBytes
  }

  return lines.length > 1 ? lines.join('').trimEnd() : ''
}

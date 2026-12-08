import { execFile as execFileCallback } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { VoiceKeySource } from '#shared/protocol/voice.ts'

const execFileAsync = promisify(execFileCallback)

const CANDIDATE_OP_BINS = ['/opt/homebrew/bin/op', '/usr/local/bin/op', '/usr/bin/op'] as const
const OP_TIMEOUT_MS = 25_000
const ENV_KEY_NAMES = ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_GENERATIVE_AI_API_KEY'] as const

export interface ResolvedGeminiKey {
  apiKey: string
  source: VoiceKeySource
}

export interface CredentialDeps {
  env?: Readonly<Record<string, string | undefined>>
  home?: string
  readText?: (path: string) => Promise<string>
  readTextSync?: (path: string) => string
  fileExists?: (path: string) => boolean
  runOp?: (bin: string, args: readonly string[], timeoutMs: number) => Promise<string>
  readStoredKey?: () => string | null
  readStoredOpRef?: () => string | null
}

export class MissingGeminiKeyError extends Error {
  readonly code = 'missing_key' as const
  constructor(message: string) {
    super(message)
    this.name = 'MissingGeminiKeyError'
  }
}

/**
 * Extracts an exported Gemini/Google API key (or `op://` reference) from shell rc content
 * without executing arbitrary shell scripts. Supports single-quoted, double-quoted, and bare values.
 */
export function parseShellRcGeminiValue(content: string): { key?: string; opRef?: string } {
  let foundKey: string | undefined
  let foundOpRef: string | undefined
  const lines = content.split(/\r?\n/)
  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const match = /^(?:export\s+)?(GEMINI_API_KEY|GOOGLE_API_KEY|GOOGLE_GENERATIVE_AI_API_KEY)\s*=\s*(.+)$/.exec(line)
    if (!match) continue
    const rhs = match[2]!.trim()
    if (!rhs) continue

    // Support `export GEMINI_API_KEY=$(op read "op://...")` or `export GEMINI_API_KEY=$(op read op://...)` safely.
    const opQuoted = /^\$\(\s*op\s+read\s+(['"])(op:\/\/[^'"]+)\1\s*\)/.exec(rhs)
    const opBare = /^\$\(\s*op\s+read\s+(op:\/\/[^\s)]+)\s*\)/.exec(rhs)
    if (opQuoted || opBare) {
      foundOpRef = (opQuoted?.[2] ?? opBare?.[1])!.trim()
      continue
    }

    let value = ''
    if (rhs.startsWith('"')) {
      const end = rhs.indexOf('"', 1)
      if (end > 1) value = rhs.slice(1, end)
    } else if (rhs.startsWith("'")) {
      const end = rhs.indexOf("'", 1)
      if (end > 1) value = rhs.slice(1, end)
    } else {
      const comment = rhs.indexOf(' #')
      value = (comment >= 0 ? rhs.slice(0, comment) : rhs).trim()
    }
    value = value.trim()
    if (!value) continue
    if (value.startsWith('op://')) {
      foundOpRef = value
    } else if (!value.includes('$(') && !value.includes('`') && !value.startsWith('$')) {
      foundKey = value
    }
  }
  return { ...(foundKey ? { key: foundKey } : {}), ...(foundOpRef ? { opRef: foundOpRef } : {}) }
}

function findOpBinary(env: Readonly<Record<string, string | undefined>>, fileExists: (path: string) => boolean): string | null {
  for (const candidate of CANDIDATE_OP_BINS) {
    if (fileExists(candidate)) return candidate
  }
  const pathEnv = env.PATH ?? ''
  for (const dir of pathEnv.split(':')) {
    if (!dir) continue
    const candidate = join(dir, 'op')
    if (fileExists(candidate)) return candidate
  }
  return null
}

async function defaultRunOp(bin: string, args: readonly string[], timeoutMs: number): Promise<string> {
  const { stdout } = await execFileAsync(bin, [...args], {
    timeout: timeoutMs,
    maxBuffer: 1024 * 1024,
    windowsHide: true,
  })
  return stdout
}

function extractKeyFromOpItemJson(rawJson: string): string | null {
  let parsed: { fields?: Array<{ id?: string; label?: string; type?: string; value?: string }> }
  try {
    parsed = JSON.parse(rawJson) as typeof parsed
  } catch {
    return null
  }
  const fields = Array.isArray(parsed.fields) ? parsed.fields : []
  const priority = (field: { id?: string; label?: string; type?: string }) => {
    const id = (field.id ?? '').toLowerCase()
    const label = (field.label ?? '').toLowerCase()
    if (id === 'credential' || label === 'credential' || label.includes('api key') || label.includes('apikey')) return 0
    if (id === 'password' || label === 'password' || field.type === 'CONCEALED') return 1
    return 2
  }
  const candidates = fields
    .filter((f) => typeof f.value === 'string' && f.value.trim().length >= 16)
    .sort((a, b) => priority(a) - priority(b))
  return candidates[0]?.value?.trim() ?? null
}

async function readFromOnePassword(
  refOrTitle: string,
  env: Readonly<Record<string, string | undefined>>,
  fileExists: (path: string) => boolean,
  runOp: (bin: string, args: readonly string[], timeoutMs: number) => Promise<string>,
): Promise<string> {
  const bin = findOpBinary(env, fileExists)
  if (!bin) {
    throw new MissingGeminiKeyError('1Password CLI (`op`) was not found. Install it or export GEMINI_API_KEY in ~/.zshrc.')
  }
  const trimmed = refOrTitle.trim()
  if (!trimmed) throw new MissingGeminiKeyError('1Password reference is empty.')
  if (trimmed.startsWith('op://')) {
    const out = (await runOp(bin, ['read', trimmed], OP_TIMEOUT_MS)).trim()
    if (!out) throw new MissingGeminiKeyError(`1Password reference "${trimmed}" returned an empty value.`)
    return out
  }
  const raw = await runOp(bin, ['item', 'get', trimmed, '--format', 'json'], OP_TIMEOUT_MS)
  const key = extractKeyFromOpItemJson(raw)
  if (!key) {
    throw new MissingGeminiKeyError(`1Password item "${trimmed}" does not have a readable API key / credential field.`)
  }
  return key
}

/**
 * Resolves the Gemini API key in host memory only. Never logs or returns secrets to callers outside the host.
 * Resolution order:
 * 1. Explicit 1Password reference (`opRef`) if supplied by the user
 * 2. Process environment (`GEMINI_API_KEY` / `GOOGLE_API_KEY` / `GOOGLE_GENERATIVE_AI_API_KEY`)
 * 3. `~/.zshrc` export (picked up immediately even if added while Hobkin was already running)
 * 4. `HOBKIN_GEMINI_OP_REF` 1Password reference if set in the environment
 */
export class GeminiKeyStore {
  private cached: { cacheKey: string; resolved: ResolvedGeminiKey } | null = null
  private readonly deps: Required<CredentialDeps>

  constructor(deps: CredentialDeps = {}) {
    this.deps = {
      env: deps.env ?? process.env,
      home: deps.home ?? homedir(),
      readText: deps.readText ?? ((p) => readFile(p, 'utf8')),
      readTextSync: deps.readTextSync ?? ((p) => readFileSync(p, 'utf8')),
      fileExists: deps.fileExists ?? existsSync,
      runOp: deps.runOp ?? defaultRunOp,
      readStoredKey: deps.readStoredKey ?? (() => null),
      readStoredOpRef: deps.readStoredOpRef ?? (() => null),
    }
  }

  clear(): void {
    this.cached = null
  }

  /** Fast non-interactive check of which key source is configured (never invokes `op` or Touch ID). */
  detectSource(): VoiceKeySource | null {
    if (this.deps.readStoredOpRef()?.trim()) return '1password'
    if (this.deps.readStoredKey()?.trim()) return 'settings'
    for (const name of ENV_KEY_NAMES) {
      const value = this.deps.env[name]?.trim()
      if (value) return value.startsWith('op://') ? '1password' : 'env'
    }
    const zshrcPath = join(this.deps.home, '.zshrc')
    if (this.deps.fileExists(zshrcPath)) {
      try {
        const parsed = parseShellRcGeminiValue(this.deps.readTextSync(zshrcPath))
        if (parsed.key) return 'zshrc'
        if (parsed.opRef) return '1password'
      } catch {
        // Ignore unreadable rc file.
      }
    }
    if (this.deps.env.HOBKIN_GEMINI_OP_REF?.trim()) return '1password'
    return null
  }

  async resolve(opRef?: string): Promise<ResolvedGeminiKey> {
    const normalizedOpRef = opRef?.trim() || this.deps.readStoredOpRef()?.trim() || ''
    const cacheKey = normalizedOpRef || '__default__'
    if (this.cached && this.cached.cacheKey === cacheKey) {
      return this.cached.resolved
    }

    // 1. Explicit 1Password item/reference requested by user or saved in settings.
    if (normalizedOpRef) {
      try {
        const apiKey = await readFromOnePassword(normalizedOpRef, this.deps.env, this.deps.fileExists, this.deps.runOp)
        const resolved: ResolvedGeminiKey = { apiKey, source: '1password' }
        this.cached = { cacheKey, resolved }
        return resolved
      } catch (error) {
        if (error instanceof MissingGeminiKeyError) throw error
        throw new MissingGeminiKeyError(
          `Could not read Gemini key from 1Password (${normalizedOpRef}). Check Touch ID approval or item name.`,
        )
      }
    }

    // 2. Key saved directly in Hobkin Voice settings (~/.hobkin/voice.json, 0600).
    const storedKey = this.deps.readStoredKey()?.trim()
    if (storedKey) {
      const resolved: ResolvedGeminiKey = { apiKey: storedKey, source: 'settings' }
      this.cached = { cacheKey, resolved }
      return resolved
    }

    // 3. Process environment variables.
    for (const name of ENV_KEY_NAMES) {
      const value = this.deps.env[name]?.trim()
      if (value && !value.startsWith('op://')) {
        const resolved: ResolvedGeminiKey = { apiKey: value, source: 'env' }
        this.cached = { cacheKey, resolved }
        return resolved
      }
      if (value?.startsWith('op://')) {
        const apiKey = await readFromOnePassword(value, this.deps.env, this.deps.fileExists, this.deps.runOp)
        const resolved: ResolvedGeminiKey = { apiKey, source: '1password' }
        this.cached = { cacheKey, resolved }
        return resolved
      }
    }

    // 3. Fresh read of ~/.zshrc so newly added `export GEMINI_API_KEY=...` works without restarting Hobkin.
    const zshrcPath = join(this.deps.home, '.zshrc')
    if (this.deps.fileExists(zshrcPath)) {
      try {
        const content = await this.deps.readText(zshrcPath)
        const parsed = parseShellRcGeminiValue(content)
        if (parsed.key) {
          const resolved: ResolvedGeminiKey = { apiKey: parsed.key, source: 'zshrc' }
          this.cached = { cacheKey, resolved }
          return resolved
        }
        if (parsed.opRef) {
          const apiKey = await readFromOnePassword(parsed.opRef, this.deps.env, this.deps.fileExists, this.deps.runOp)
          const resolved: ResolvedGeminiKey = { apiKey, source: '1password' }
          this.cached = { cacheKey, resolved }
          return resolved
        }
      } catch (error) {
        if (error instanceof MissingGeminiKeyError) throw error
        // Ignore unreadable rc file and fall through.
      }
    }

    // 4. Optional environment 1Password reference.
    const envOpRef = this.deps.env.HOBKIN_GEMINI_OP_REF?.trim()
    if (envOpRef) {
      const apiKey = await readFromOnePassword(envOpRef, this.deps.env, this.deps.fileExists, this.deps.runOp)
      const resolved: ResolvedGeminiKey = { apiKey, source: '1password' }
      this.cached = { cacheKey, resolved }
      return resolved
    }

    throw new MissingGeminiKeyError(
      'No Gemini API key found. Add your key in Settings → Voice mode, or export GEMINI_API_KEY in ~/.zshrc.',
    )
  }
}

/** Strips any occurrence of the active key from diagnostic text before it leaves the host. */
export function redactSecret(text: string, secret?: string | null): string {
  let clean = text
  if (secret && secret.length >= 8) {
    clean = clean.split(secret).join('[redacted]')
  }
  return clean
    .replace(/(?:AIza|AQ\.)[0-9A-Za-z._-]{20,}/g, '[redacted]')
    .replace(/[?&]key=[^&\s]+/gi, '?key=[redacted]')
}

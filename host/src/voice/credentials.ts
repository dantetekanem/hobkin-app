import { execFile as execFileCallback } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { VoiceKeySource } from '#shared/protocol/voice.ts'
import type { StoredVoiceConfig, StoredVoiceProxyConfig } from './settings.ts'

const execFileAsync = promisify(execFileCallback)

const CANDIDATE_OP_BINS = ['/opt/homebrew/bin/op', '/usr/local/bin/op', '/usr/bin/op'] as const
const OP_TIMEOUT_MS = 25_000
const ENV_KEY_NAMES = ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_GENERATIVE_AI_API_KEY'] as const

export interface ResolvedGeminiKey {
  apiKey: string
  source: VoiceKeySource
  authMode?: 'query' | 'bearer'
  wsUrl?: string
  model?: string
  headers?: Record<string, string>
}

export interface CredentialDeps {
  env?: Readonly<Record<string, string | undefined>>
  home?: string
  readText?: (path: string) => Promise<string>
  readTextSync?: (path: string) => string
  fileExists?: (path: string) => boolean
  runOp?: (bin: string, args: readonly string[], timeoutMs: number) => Promise<string>
  runTokenCommand?: (bin: string, args: readonly string[], timeoutMs: number) => Promise<string>
  readStored?: () => StoredVoiceConfig | null
  readStoredProxy?: () => StoredVoiceProxyConfig | null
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

async function runDirect(bin: string, args: readonly string[], timeoutMs: number): Promise<string> {
  const { stdout } = await execFileAsync(bin, [...args], {
    timeout: timeoutMs,
    shell: false,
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

function parseTokenCommand(raw?: string): string[] | undefined {
  const value = raw?.trim()
  if (!value) return undefined
  if (!value.startsWith('[')) return value.split(/\s+/)
  try {
    const args: unknown = JSON.parse(value)
    if (Array.isArray(args) && args.length && args.every((arg) => typeof arg === 'string' && arg.trim())) return args
  } catch {
    // Malformed argv: never interpret it as shell source.
  }
  return undefined
}

/** Prefer personal credentials; use the private proxy only when none are configured. */
export class GeminiKeyStore {
  private cached: { cacheKey: string; resolved: ResolvedGeminiKey } | null = null
  private readonly inFlight = new Map<string, Promise<ResolvedGeminiKey>>()
  private cacheGen = 0
  private readonly deps: Required<Omit<CredentialDeps, 'readStored'>> & Pick<CredentialDeps, 'readStored'>

  constructor(deps: CredentialDeps = {}) {
    this.deps = {
      env: deps.env ?? process.env,
      home: deps.home ?? homedir(),
      readText: deps.readText ?? ((p) => readFile(p, 'utf8')),
      readTextSync: deps.readTextSync ?? ((p) => readFileSync(p, 'utf8')),
      fileExists: deps.fileExists ?? existsSync,
      runOp: deps.runOp ?? runDirect,
      runTokenCommand: deps.runTokenCommand ?? runDirect,
      readStored: deps.readStored,
      readStoredProxy: deps.readStoredProxy ?? (() => null),
      readStoredKey: deps.readStoredKey ?? (() => null),
      readStoredOpRef: deps.readStoredOpRef ?? (() => null),
    }
  }

  clear(): void {
    this.cached = null
    this.cacheGen += 1
    this.inFlight.clear()
  }

  clearProxyCache(): void {
    if (this.cached?.resolved.source === 'proxy') this.cached = null
    this.cacheGen += 1
    for (const key of this.inFlight.keys()) {
      if (key.startsWith('proxy:')) this.inFlight.delete(key)
    }
  }

  private proxyConfig(storedProxy?: StoredVoiceProxyConfig | null) {
    const { env } = this.deps
    const stored = storedProxy !== undefined ? storedProxy : this.deps.readStoredProxy()
    const wsUrl = stored?.wsUrl || env.HOBKIN_VOICE_PROXY_URL?.trim()
    if (!wsUrl) return null
    try {
      const url = new URL(wsUrl)
      if (!['ws:', 'wss:'].includes(url.protocol) || !url.hostname || url.username || url.password || url.hash) return null
    } catch {
      return null
    }
    const tokenEnv = stored?.tokenEnv || env.HOBKIN_VOICE_PROXY_TOKEN_ENV?.trim()
    const envToken = env[tokenEnv || 'HOBKIN_VOICE_PROXY_TOKEN']?.trim()
    const tokenCommand = stored?.tokenCommand ?? parseTokenCommand(env.HOBKIN_VOICE_PROXY_TOKEN_CMD)
    if (!tokenEnv && !envToken && !tokenCommand?.length) return null
    return {
      wsUrl, envToken, tokenEnv, tokenCommand,
      model: stored?.model || env.HOBKIN_VOICE_PROXY_MODEL?.trim(),
      headers: stored?.headers,
    }
  }

  /** Fast non-interactive check of which key source is configured (never invokes `op` or Touch ID). */
  detectSource(preloaded?: StoredVoiceConfig): VoiceKeySource | null {
    const stored = preloaded ?? this.deps.readStored?.() ?? undefined
    const storedOpRef = stored !== undefined ? (stored.opRef ?? null) : this.deps.readStoredOpRef()
    if (storedOpRef?.trim()) return '1password'
    const storedKey = stored !== undefined ? (stored.apiKey ?? null) : this.deps.readStoredKey()
    if (storedKey?.trim()) return 'settings'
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
    return this.proxyConfig(stored !== undefined ? (stored.proxy ?? null) : undefined) ? 'proxy' : null
  }

  async resolve(opRef?: string, { forceRefresh = false }: { forceRefresh?: boolean } = {}): Promise<ResolvedGeminiKey> {
    const resolveOp = async (ref: string): Promise<ResolvedGeminiKey> => {
      if (!forceRefresh && this.cached?.resolved.source === '1password' && this.cached.cacheKey === ref) return this.cached.resolved
      const flightKey = `op:${ref}`
      if (!forceRefresh) {
        const active = this.inFlight.get(flightKey)
        if (active) return active
      }
      const gen = this.cacheGen
      const work = (async () => {
        try {
          const apiKey = await readFromOnePassword(ref, this.deps.env, this.deps.fileExists, this.deps.runOp)
          const resolved: ResolvedGeminiKey = { apiKey, source: '1password' }
          if (this.cacheGen === gen) this.cached = { cacheKey: ref, resolved }
          return resolved
        } catch (error) {
          if (error instanceof MissingGeminiKeyError) throw error
          throw new MissingGeminiKeyError('Could not read Gemini key from 1Password. Check Touch ID approval or item name.')
        }
      })()
      if (!forceRefresh) {
        this.inFlight.set(flightKey, work)
        const cleanup = () => {
          if (this.inFlight.get(flightKey) === work) this.inFlight.delete(flightKey)
        }
        work.then(cleanup, cleanup)
      }
      return work
    }

    const storedAll = this.deps.readStored?.() ?? undefined
    const ref = opRef?.trim() || (storedAll !== undefined ? storedAll.opRef : this.deps.readStoredOpRef())?.trim()
    if (ref) return resolveOp(ref)
    const stored = (storedAll !== undefined ? storedAll.apiKey : this.deps.readStoredKey())?.trim()
    if (stored) return { apiKey: stored, source: 'settings' }
    for (const name of ENV_KEY_NAMES) {
      const value = this.deps.env[name]?.trim()
      if (value) return value.startsWith('op://') ? resolveOp(value) : { apiKey: value, source: 'env' }
    }
    const zshrcPath = join(this.deps.home, '.zshrc')
    if (this.deps.fileExists(zshrcPath)) {
      let parsed: ReturnType<typeof parseShellRcGeminiValue> = {}
      try {
        parsed = parseShellRcGeminiValue(await this.deps.readText(zshrcPath))
      } catch {
        // Ignore unreadable rc file; never ignore failure resolving a configured reference.
      }
      if (parsed.key) return { apiKey: parsed.key, source: 'zshrc' }
      if (parsed.opRef) return resolveOp(parsed.opRef)
    }
    const envRef = this.deps.env.HOBKIN_GEMINI_OP_REF?.trim()
    if (envRef) return resolveOp(envRef)

    const proxy = this.proxyConfig(storedAll !== undefined ? (storedAll.proxy ?? null) : undefined)
    if (proxy) {
      const cacheKey = JSON.stringify(proxy)
      if (!forceRefresh && this.cached?.resolved.source === 'proxy' && this.cached.cacheKey === cacheKey) return this.cached.resolved
      const flightKey = `proxy:${cacheKey}`
      if (!forceRefresh) {
        const active = this.inFlight.get(flightKey)
        if (active) return active
      }
      const gen = this.cacheGen
      const work = (async () => {
        let token = proxy.envToken
        if ((!token || forceRefresh) && proxy.tokenCommand?.length) {
          const [bin, ...args] = proxy.tokenCommand
          try {
            token = (await this.deps.runTokenCommand(bin!, args, 15_000)).trim()
          } catch {
            // A command error can contain its argv, stdout and stderr. Never propagate it.
            throw new MissingGeminiKeyError('Could not fetch the configured voice proxy token.')
          }
        }
        if (!token || /[\r\n]/.test(token)) throw new MissingGeminiKeyError('No usable voice proxy token was available.')
        const resolved: ResolvedGeminiKey = {
          apiKey: token, source: 'proxy', authMode: 'bearer', wsUrl: proxy.wsUrl,
          ...(proxy.model ? { model: proxy.model } : {}), ...(proxy.headers ? { headers: proxy.headers } : {}),
        }
        if (this.cacheGen === gen) this.cached = { cacheKey, resolved }
        return resolved
      })()
      if (!forceRefresh) {
        this.inFlight.set(flightKey, work)
        const cleanup = () => {
          if (this.inFlight.get(flightKey) === work) this.inFlight.delete(flightKey)
        }
        work.then(cleanup, cleanup)
      }
      return work
    }

    throw new MissingGeminiKeyError(
      'No Gemini API key found. Add your key in Settings → Voice mode, or export GEMINI_API_KEY in ~/.zshrc.',
    )
  }
}

/** Strips any occurrence of the active key from diagnostic text before it leaves the host. */
export function redactSecret(text: string, secret?: string | null, format: 'text' | 'jsonl' = 'text'): string {
  if (format === 'jsonl') {
    // Match JSON string literals, not separators. A header or ?key= pattern must not swallow
    // the next field, and a secret containing a quote/newline must match its unescaped value.
    return text.replace(/"(?:[^"\\]|\\.)*"/g, (literal) => JSON.stringify(redactSecret(JSON.parse(literal) as string, secret)))
  }
  let clean = text
  if (secret && secret.length >= 8) {
    clean = clean.split(secret).join('[redacted]')
  }
  return clean
    .replace(/(?:AIza|AQ\.)[0-9A-Za-z._-]{20,}/g, '[redacted]')
    .replace(/([?&]key=)[^&\s]+/gi, '$1[redacted]')
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [redacted]')
    .replace(/Authorization:\s*[^\r\n]+/gi, 'Authorization: [redacted]')
    .replace(/ya29\.[A-Za-z0-9._-]+|gh[pousr]_[A-Za-z0-9_]+|sk-[A-Za-z0-9_-]{16,}|xox[baprs]-[A-Za-z0-9-]+|eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, '[redacted]')
}

/** Auth rejection can be delivered as a WS close, HTTP status, or provider error text. */
export function isAuthOrTokenError(code: number, messageOrReason: string): boolean {
  if ([401, 403, 1008, 4401, 4403].includes(code)) return true
  const reason = messageOrReason.replace(/[_-]+/g, ' ')
  return /\b(?:401|403|1008)\b|unauthori[sz]ed|not authori[sz]ed|forbidden|unauthenticated|authentication|permission|access denied|auth(?:ori[sz]ation)? (?:error|failed|required)/i.test(reason)
    || /(?:invalid|expired|revoked) (?:access |bearer |auth )?(?:api key|token|credential)|(?:token|credential|api key).*?(?:invalid|expired|revoked)/i.test(reason)
}

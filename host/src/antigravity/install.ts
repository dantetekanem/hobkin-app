import { execFile, spawn } from 'node:child_process'
import { accessSync, constants, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'
import {
  ANTIGRAVITY_LEVELS,
  type AntigravityLevel,
  type AntigravityModelOption,
  type AntigravityQuotaBucket,
  type AntigravityQuotaGroup,
  type AntigravityStatus,
} from '#shared/protocol/antigravity.ts'

/** The places Antigravity CLI installs itself, for a host that launchd started with a short PATH. */
const PLACES = (home: string): string[] => [join(home, '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin']

export interface FindAgyOptions {
  path?: string
  home?: string
  /** Replaces the places after the PATH. */
  places?: readonly string[]
}

/** The `agy` program to run: the first one on PATH, then where Antigravity CLI installs itself. */
export function findAgy({ path = process.env.PATH ?? '', home = homedir(), places }: FindAgyOptions = {}): string | null {
  for (const folder of [...path.split(delimiter), ...(places ?? PLACES(home))]) {
    if (!folder) continue
    const file = join(folder, 'agy')
    try {
      accessSync(file, constants.X_OK)
      if (statSync(file).isFile()) return file
    } catch {
      // Not here.
    }
  }
  return null
}

export type AgyRun = (
  file: string,
  args: readonly string[],
  options: { timeout: number; maxBuffer: number; encoding: 'utf8' },
  done: (error: Error | null, stdout: string, stderr: string) => void,
) => unknown

const run: AgyRun = (file, args, options, done) => execFile(file, [...args], options, done)

export interface AcpProbeResult {
  signedIn: boolean | null
  plan: string | null
  models: AntigravityModelOption[]
}

export interface AntigravityStatusOptions {
  find?: () => string | null
  run?: AgyRun
  probeAcp?: (file: string, timeoutMs: number) => Promise<AcpProbeResult | null>
  timeoutMs?: number
  /** Skip the in-memory ACP metadata cache (used in tests or explicit refresh). */
  fresh?: boolean
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value.trim() : null)
const EPOCH_ZERO = '1970-01-01T00:00:00Z'

function output(execute: AgyRun, file: string, args: string[], timeout: number): Promise<string | null> {
  const answered = (error: Error | null, stdout: string) =>
    !error || (typeof (error as { code?: unknown }).code === 'number' && Boolean(stdout?.trim()))
  return new Promise((resolve) => {
    try {
      execute(file, args, { timeout, maxBuffer: 256 * 1024, encoding: 'utf8' }, (error, stdout) =>
        resolve(answered(error, stdout) ? stdout : null),
      )
    } catch {
      resolve(null)
    }
  })
}

/** Parses `agy usage --json` stdout into quota groups and inferred sign-in state. */
export function parseUsageJson(raw: string | null): { signedIn: boolean | null; groups: AntigravityQuotaGroup[] } {
  if (!raw) return { signedIn: null, groups: [] }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { signedIn: null, groups: [] }
  }
  if (!isRecord(parsed)) return { signedIn: null, groups: [] }
  const status = text(parsed.status)
  if (status && status !== 'SUCCESS') {
    const response = text(parsed.response) ?? ''
    if (/auth|login|sign.?in|credential/i.test(response)) return { signedIn: false, groups: [] }
    return { signedIn: null, groups: [] }
  }
  const command = isRecord(parsed.command) ? parsed.command : null
  const data = isRecord(command?.data) ? command.data : null
  const rawGroups = Array.isArray(data?.groups) ? data.groups : []
  const groups: AntigravityQuotaGroup[] = []
  for (const entry of rawGroups) {
    if (!isRecord(entry)) continue
    const name = text(entry.name)
    if (!name) continue
    const rawBuckets = Array.isArray(entry.buckets) ? entry.buckets : []
    const buckets: AntigravityQuotaBucket[] = []
    for (const bucket of rawBuckets) {
      if (!isRecord(bucket)) continue
      const id = text(bucket.id)
      const bName = text(bucket.name)
      const window = text(bucket.window) ?? ''
      const remaining = typeof bucket.remaining_fraction === 'number' && Number.isFinite(bucket.remaining_fraction)
        ? Math.max(0, Math.min(1, bucket.remaining_fraction))
        : null
      if (!id || !bName || remaining === null) continue
      const resetRaw = text(bucket.reset_time)
      const resetTime = resetRaw && resetRaw !== EPOCH_ZERO && Date.parse(resetRaw) > 0 ? resetRaw : null
      buckets.push({ id, name: bName, window, remainingFraction: remaining, resetTime })
    }
    groups.push({ name, description: text(entry.description) ?? '', buckets })
  }
  return { signedIn: status === 'SUCCESS' ? true : null, groups }
}

/** Extracts `AntigravityModelOption[]` from ACP `session/new` response (`models` + `configOptions`). */
export function parseAcpModels(result: Record<string, unknown>): AntigravityModelOption[] {
  const configOptions = Array.isArray(result.configOptions) ? result.configOptions.filter(isRecord) : []
  const thoughtOption = configOptions.find((opt) => opt.id === 'thought_level')
  const thoughtValues: AntigravityLevel[] = Array.isArray(thoughtOption?.options)
    ? thoughtOption.options
        .filter(isRecord)
        .map((o) => String(o.value ?? ''))
        .filter((v): v is AntigravityLevel => (ANTIGRAVITY_LEVELS as readonly string[]).includes(v))
    : [...ANTIGRAVITY_LEVELS]
  const standardEfforts: readonly AntigravityLevel[] = thoughtValues.length ? thoughtValues : ANTIGRAVITY_LEVELS

  const modelsObj = isRecord(result.models) ? result.models : null
  const available = Array.isArray(modelsObj?.availableModels) ? modelsObj.availableModels.filter(isRecord) : []
  const modelConfig = configOptions.find((opt) => opt.id === 'model')
  const fallbackOptions = Array.isArray(modelConfig?.options) ? modelConfig.options.filter(isRecord) : []

  const seen = new Set<string>()
  const out: AntigravityModelOption[] = []
  const push = (id: string | null, name: string | null) => {
    if (!id || seen.has(id)) return
    seen.add(id)
    const isOrchestrator = /orchestrator/i.test(id) || /orchestrator/i.test(name ?? '')
    out.push({
      id,
      name: name ?? id,
      efforts: isOrchestrator ? [] : standardEfforts,
    })
  }
  for (const item of available) push(text(item.modelId), text(item.name))
  if (out.length === 0) {
    for (const item of fallbackOptions) push(text(item.value), text(item.name))
  }
  return out
}

/**
 * Probes `agy acp` with `initialize` + `session/new` + `session/close` (no model call) to read account plan tier,
 * sign-in status, and live available models.
 */
export function probeAcpCapabilities(file: string, timeoutMs = 8000): Promise<AcpProbeResult | null> {
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(file, ['acp'], { cwd: homedir(), stdio: ['pipe', 'pipe', 'pipe'], shell: false })
    } catch {
      return resolve(null)
    }

    let settled = false
    let buf = ''
    let nextId = 1
    let initId = 0
    let newId = 0
    let closeId = 0
    let sessionId: string | null = null
    let result: AcpProbeResult | null = null

    const finish = (value: AcpProbeResult | null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try {
        child.stdin?.end()
      } catch {
        // Closed already.
      }
      try {
        child.kill('SIGTERM')
      } catch {
        // Exited already.
      }
      resolve(value)
    }

    const send = (method: string, params: Record<string, unknown>): number => {
      const id = nextId++
      try {
        child.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
      } catch {
        finish(result)
      }
      return id
    }

    const timer = setTimeout(() => finish(result), timeoutMs)
    timer.unref()

    child.on('error', () => finish(result))
    child.on('close', () => finish(result))
    child.stdin?.on('error', () => {})

    child.stdout?.on('data', (chunk: Buffer) => {
      buf += chunk.toString('utf8')
      let newline: number
      while ((newline = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, newline).trim()
        buf = buf.slice(newline + 1)
        if (!line) continue
        let msg: unknown
        try {
          msg = JSON.parse(line)
        } catch {
          continue
        }
        if (!isRecord(msg) || typeof msg.id !== 'number') continue

        if (msg.id === initId) {
          if (isRecord(msg.error)) {
            finish(msg.error.code === -32000 ? { signedIn: false, plan: null, models: [] } : null)
            return
          }
          newId = send('session/new', { cwd: homedir(), mcpServers: [] })
        } else if (msg.id === newId) {
          if (isRecord(msg.error)) {
            const code = msg.error.code
            const message = text(msg.error.message) ?? ''
            if (code === -32000 || /auth|sign.?in|login/i.test(message)) {
              finish({ signedIn: false, plan: null, models: [] })
            } else {
              finish(null)
            }
            return
          }
          const body = isRecord(msg.result) ? msg.result : {}
          sessionId = text(body.sessionId)
          const meta = isRecord(body._meta) ? body._meta : null
          const agyMeta = isRecord(meta?.antigravity) ? meta.antigravity : null
          const tier = isRecord(agyMeta?.tier) ? agyMeta.tier : null
          result = {
            signedIn: true,
            plan: text(tier?.name),
            models: parseAcpModels(body),
          }
          if (sessionId) {
            closeId = send('session/close', { sessionId })
          } else {
            finish(result)
          }
        } else if (msg.id === closeId) {
          finish(result)
        }
      }
    })

    initId = send('initialize', {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: 'hobkin', version: '0.4.15' },
    })
  })
}

const ACP_CACHE_MS = 5 * 60_000
const acpCache = new Map<string, { at: number; promise: Promise<AcpProbeResult | null> }>()

function cachedProbe(file: string, probe: (file: string, timeoutMs: number) => Promise<AcpProbeResult | null>, timeoutMs: number, fresh: boolean): Promise<AcpProbeResult | null> {
  const now = Date.now()
  const kept = acpCache.get(file)
  if (!fresh && kept && now - kept.at < ACP_CACHE_MS) return kept.promise
  const promise = probe(file, timeoutMs)
  acpCache.set(file, { at: now, promise })
  promise.then((value) => {
    if (!value && acpCache.get(file)?.promise === promise) acpCache.delete(file)
  }, () => {
    if (acpCache.get(file)?.promise === promise) acpCache.delete(file)
  })
  return promise
}

/** Clears cached ACP probe results (for tests or after sign-in changes). */
export function clearAntigravityStatusCache(): void {
  acpCache.clear()
}

/** Whether Antigravity CLI is installed, signed in, its plan tier, live account models, and rolling quota. */
export async function antigravityStatus({
  find = findAgy,
  run: execute = run,
  probeAcp = probeAcpCapabilities,
  timeoutMs = 8000,
  fresh = false,
}: AntigravityStatusOptions = {}): Promise<AntigravityStatus> {
  const file = find()
  if (!file) {
    return { installed: false, version: null, signedIn: null, plan: null, models: [], quota: [] }
  }

  const [versionText, usageText, acp] = await Promise.all([
    output(execute, file, ['--version'], Math.min(timeoutMs, 5000)),
    output(execute, file, ['usage', '--json'], timeoutMs),
    cachedProbe(file, probeAcp, timeoutMs, fresh),
  ])

  const version = versionText?.match(/\d+\.\d+\.\d+\S*/)?.[0] ?? null
  const usage = parseUsageJson(usageText)
  const signedIn = acp?.signedIn ?? usage.signedIn

  return {
    installed: true,
    version,
    signedIn,
    plan: signedIn === false ? null : (acp?.plan ?? null),
    models: signedIn === false ? [] : (acp?.models ?? []),
    quota: signedIn === false ? [] : usage.groups,
  }
}

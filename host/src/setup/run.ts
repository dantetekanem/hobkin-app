import { execFile } from 'node:child_process'
import { scrubText } from '#shared/integrations/redact.ts'
import type { Fetched, NodeFetch } from '../pi/node.ts'
import type { PiRun } from '../pi/install.ts'

/**
 * What the setup's program installs share (025-onboarding): one way to run a program with a time limit, one way to say
 * why it failed, and one way to download, each in plain words with anything shaped like a secret hidden.
 */

const LAST_LINES = 8
const ANSI = /\x1b\[[0-9;]*m/g
const MAX_REDIRECTS = 5
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])

export const MAX_TEXT_BYTES = 2 * 1024 * 1024
export const MAX_ARCHIVE_BYTES = 100 * 1024 * 1024
export const MINIMAL_ENV_KEYS = ['PATH', 'HOME', 'TMPDIR', 'USER', 'LOGNAME', 'LANG', 'LC_ALL', 'TZ', 'TERM'] as const

export const realRun: PiRun = (file, args, options, done) => execFile(file, [...args], options, done)
export const realFetch: NodeFetch = (url, init) => fetch(url, init)

/** Explicit minimal allowlist environment for installer subprocesses: never passes ambient secrets or HOBKIN_* tokens. */
export function minimalEnv(env: NodeJS.ProcessEnv = process.env, extra: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  const result: NodeJS.ProcessEnv = {}
  for (const key of MINIMAL_ENV_KEYS) {
    const value = env[key]
    if (typeof value === 'string') result[key] = value
  }
  for (const [key, value] of Object.entries(extra)) {
    if (typeof value === 'string') result[key] = value
  }
  return result
}

/** Validates one archive member path before extraction: relative, no backslashes, no `..`, and within `requiredPrefix` when given. */
export function isSafeArchiveEntry(entry: string, requiredPrefix?: string): boolean {
  if (!entry || entry.includes('\0') || entry.includes('\\') || entry.startsWith('/')) return false
  const normalized = entry.replace(/\/+$/, '')
  if (!normalized) return false
  const segments = normalized.split('/')
  if (segments.some((segment) => segment === '' || segment === '..')) return false
  if (requiredPrefix !== undefined) {
    return normalized === requiredPrefix || normalized.startsWith(`${requiredPrefix}/`)
  }
  return true
}

export interface Ran {
  error: (Error & { killed?: boolean }) | null
  stdout: string
  stderr: string
}

/** Runs a program and answers with how it ended. It never throws. */
export function ran(run: PiRun, file: string, args: readonly string[], timeout: number, env: NodeJS.ProcessEnv = minimalEnv()): Promise<Ran> {
  return new Promise((resolve) => {
    try {
      run(file, args, { timeout, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8', env }, (error, stdout, stderr) =>
        resolve({ error, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') }),
      )
    } catch (error) {
      resolve({ error: error instanceof Error ? error : Error(String(error)), stdout: '', stderr: '' })
    }
  })
}

/** The last lines a program printed, without colors. */
export function lastLines(printed: string): string[] {
  return printed
    .replace(ANSI, '')
    .split('\n')
    .map((line) => line.trimEnd())
    .filter(Boolean)
    .slice(-LAST_LINES)
}

/** Plain words, then the last lines the program printed, with anything shaped like a secret hidden. */
export function failure(words: string, { error, stdout, stderr }: Ran, limitMs: number): Error {
  const slow = error?.killed ? ` It took longer than ${Math.round(limitMs / 60_000)} minutes, so it was stopped.` : ''
  const lines = lastLines(stderr.trim() ? stderr : stdout)

  let said = ''
  if (lines.length) said = `\n${lines.join('\n')}`
  else if (!slow) said = ` ${error?.message ?? ''}`

  return Error(scrubText(`${words}${slow}${said}`.trimEnd()))
}

export class DownloadPolicyError extends Error {
  constructor(message: string) {
    super(scrubText(message))
    this.name = 'DownloadPolicyError'
  }
}

export interface DownloadOptions {
  maxBytes?: number
  /** Permits `http://localhost` / `http://127.0.0.1` / `http://[::1]` only for local loopback test mocks. */
  allowHttpLoopback?: boolean
  statusMessage?: (status: number) => string
  timeoutMessage?: () => string
  networkMessage?: (detail: string) => string
}

function validateDownloadUrl(rawUrl: string, site: string, allowHttpLoopback: boolean): URL {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    throw new DownloadPolicyError(`Refused an invalid download address for ${site}, so nothing was installed.`)
  }
  if (parsed.protocol === 'https:') return parsed
  if (allowHttpLoopback && parsed.protocol === 'http:' && LOOPBACK_HOSTS.has(parsed.hostname)) return parsed
  throw new DownloadPolicyError(`Refused a non-HTTPS download address for ${site}, so nothing was installed.`)
}

function formatByteCap(maxBytes: number): string {
  if (maxBytes >= 1024 * 1024) return `${Math.round((maxBytes / (1024 * 1024)) * 10) / 10} MiB`
  if (maxBytes >= 1024) return `${Math.round(maxBytes / 1024)} KiB`
  return `${maxBytes} bytes`
}

/** Reads a response stream up to `maxBytes`, aborting early if the response exceeds the cap. */
export async function readBoundedBytes(answer: Fetched, site: string, maxBytes: number): Promise<Uint8Array> {
  const lengthHeader = answer.headers?.get('content-length')
  if (lengthHeader) {
    const declared = Number(lengthHeader)
    if (Number.isFinite(declared) && declared > maxBytes) {
      await answer.body?.cancel?.().catch(() => {})
      throw new DownloadPolicyError(`The download from ${site} exceeded the ${formatByteCap(maxBytes)} size limit, so nothing was installed.`)
    }
  }

  if (answer.body && typeof answer.body.getReader === 'function') {
    const reader = answer.body.getReader()
    const chunks: Uint8Array[] = []
    let total = 0
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        if (!value || value.byteLength === 0) continue
        total += value.byteLength
        if (total > maxBytes) {
          await reader.cancel().catch(() => {})
          throw new DownloadPolicyError(`The download from ${site} exceeded the ${formatByteCap(maxBytes)} size limit, so nothing was installed.`)
        }
        chunks.push(value)
      }
    } finally {
      reader.releaseLock()
    }
    const combined = new Uint8Array(total)
    let offset = 0
    for (const chunk of chunks) {
      combined.set(chunk, offset)
      offset += chunk.byteLength
    }
    return combined
  }

  const raw = new Uint8Array(await answer.arrayBuffer())
  if (raw.byteLength > maxBytes) {
    throw new DownloadPolicyError(`The download from ${site} exceeded the ${formatByteCap(maxBytes)} size limit, so nothing was installed.`)
  }
  return raw
}

/** Downloads one file with `credentials: 'omit'`, HTTPS-only redirect validation, and a streaming byte cap. */
export async function download<T>(
  fetcher: NodeFetch,
  url: string,
  site: string,
  limitMs: number,
  body: (answer: { text(): Promise<string>; arrayBuffer(): Promise<ArrayBuffer> }) => Promise<T>,
  options: DownloadOptions = {},
): Promise<T> {
  const allowHttpLoopback = options.allowHttpLoopback === true
  const failed = (error: unknown) => {
    if (error instanceof DownloadPolicyError) return error
    if (error instanceof Error && error.name === 'TimeoutError') {
      return Error(
        options.timeoutMessage
          ? options.timeoutMessage()
          : `The download from ${site} took longer than ${Math.round(limitMs / 60_000)} minutes, so it was stopped and nothing was installed.`,
      )
    }
    const message = error instanceof Error ? error.message : String(error)
    const cause = error instanceof Error && error.cause instanceof Error ? `: ${error.cause.message}` : ''
    const detail = `${message}${cause}`
    return Error(
      scrubText(
        options.networkMessage
          ? options.networkMessage(detail)
          : `Nothing could be downloaded from ${site}, so nothing was installed. This Mac may be offline, or ${site} did not answer. (${detail})`,
      ),
    )
  }

  validateDownloadUrl(url, site, allowHttpLoopback)
  const signal = AbortSignal.timeout(limitMs)
  let currentUrl = url
  let answer: Fetched | undefined

  try {
    for (let redirects = 0; ; redirects += 1) {
      answer = await fetcher(currentUrl, { signal, credentials: 'omit', redirect: 'manual' })
      if (answer.status >= 300 && answer.status < 400) {
        await answer.body?.cancel?.().catch(() => {})
        if (redirects >= MAX_REDIRECTS) {
          throw new DownloadPolicyError(`${site} redirected too many times, so nothing was installed.`)
        }
        const location = answer.headers?.get('location')
        if (!location) {
          throw new DownloadPolicyError(`${site} returned a redirect without a destination, so nothing was installed.`)
        }
        const next = new URL(location, currentUrl).toString()
        validateDownloadUrl(next, site, allowHttpLoopback)
        currentUrl = next
        continue
      }
      break
    }
  } catch (error) {
    throw failed(error)
  }

  if (answer.url) validateDownloadUrl(answer.url, site, allowHttpLoopback)
  if (!answer.ok) {
    throw Error(options.statusMessage ? options.statusMessage(answer.status) : `${site} answered ${answer.status} for ${url}, so nothing was installed.`)
  }

  const bounded = {
    text: async () => new TextDecoder().decode(await readBoundedBytes(answer, site, options.maxBytes ?? MAX_TEXT_BYTES)),
    arrayBuffer: async () => {
      const bytes = await readBoundedBytes(answer, site, options.maxBytes ?? MAX_ARCHIVE_BYTES)
      return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
    },
  }
  try {
    return await body(bounded)
  } catch (error) {
    throw failed(error)
  }
}

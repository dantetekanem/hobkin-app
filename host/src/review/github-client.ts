/**
 * Centralized GitHub REST client for Change Review.
 *
 * Eliminates REST call amplification across review watchers and openers by combining:
 * 1. In-flight GET coalescing (identical concurrent reads share one `gh api` process).
 * 2. Bounded concurrency with priority scheduling (interactive requests run ahead of background polls).
 * 3. Bounded conditional-ETag (`If-None-Match` / `304 Not Modified`) and short freshness caching
 *    (`304` responses cost zero GitHub core quota).
 * 4. Shared rate-limit circuit breaker and interactive quota reserve (`X-RateLimit-Remaining` /
 *    `X-RateLimit-Reset` / `Retry-After` / `403` rate-limit detection).
 * 5. Automatic prefix invalidation on mutating requests (`POST` / `PUT` / `PATCH` / `DELETE`).
 */
import { GITHUB_SETUP } from '#shared/review/github-setup.ts'
import type { ApiCall, HostApi } from './code-hosts.ts'
import type { GhCall, GhOutcome } from './gh.ts'

export const DEFAULT_MAX_CONCURRENT = 6
export const DEFAULT_RESERVE_QUOTA = 500
export const DEFAULT_BACKGROUND_FRESH_MS = 5 * 60_000
/** Interactive reads always revalidate (0 quota on 304 Not Modified) so approve/merge never sees a stale PR head. */
export const DEFAULT_INTERACTIVE_FRESH_MS = 0
export const DEFAULT_MAX_CACHE_ENTRIES = 500
const DEFAULT_BREAKER_FALLBACK_MS = 60_000

const RATE_LIMIT_RE = /rate limit exceeded|secondary rate limit|HTTP 429|\b429 Too Many Requests\b/i
const SECONDARY_RATE_LIMIT_RE = /secondary rate limit|HTTP 429|\b429 Too Many Requests\b/i
const AUTH_ERROR_RE = /\bHTTP 401\b|\bBad credentials\b/i
const TOKEN_RE = /gh[opsu]_[A-Za-z0-9]{20,}/g

export class GitHubRateLimitError extends Error {
  readonly resetAt: number | null
  readonly remaining: number | null
  readonly backgroundShed: boolean

  constructor(message: string, details: { resetAt: number | null; remaining: number | null; backgroundShed?: boolean }) {
    super(message)
    this.name = 'GitHubRateLimitError'
    this.resetAt = details.resetAt
    this.remaining = details.remaining
    this.backgroundShed = details.backgroundShed === true
  }
}

export interface GitHubRestStats {
  readonly networkCalls: number
  readonly coalesced: number
  readonly cacheHits: number
  readonly etag304Hits: number
  readonly backgroundShed: number
  readonly remaining: number | null
  readonly limit: number | null
  readonly resetAt: number | null
  readonly blockedUntil: number | null
  readonly secondaryBlockedUntil: number | null
  readonly inFlight: number
  readonly cacheSize: number
}

export interface GitHubRestClientOptions {
  now?: () => number
  maxConcurrent?: number
  reserveQuota?: number
  backgroundFreshMs?: number
  interactiveFreshMs?: number
  maxCacheEntries?: number
  timeoutMs?: number
  log?: (line: string) => void
}

export interface GitHubRestClient {
  readonly api: HostApi
  /** Direct GET helper with explicit priority/freshness. */
  get(path: string, options?: { priority?: 'interactive' | 'background'; fresh?: boolean; timeoutMs?: number }): Promise<string>
  /** Read current circuit-breaker / budget state without spawning `gh`. */
  canRunBackground(): boolean
  /** True while either the core quota breaker or a secondary `Retry-After` window is active. */
  isRateLimited(): boolean
  /** Records rate-limit headers or errors observed by non-REST `gh` commands into the shared breaker. */
  recordRateLimit(details: { stderr?: string; stdout?: string; headers?: Map<string, string>; retryAfterMs?: number }): boolean
  /** Runs a non-REST `gh` call under the shared concurrency cap and rate-limit breaker. */
  runGuarded<T>(priority: 'interactive' | 'background', task: () => Promise<T>): Promise<T>
  /** Current diagnostics and counters. */
  stats(): GitHubRestStats
  /** Clear cached entries (e.g., for a repo/PR prefix or all). */
  invalidate(prefix?: string): void
}

interface CacheEntry {
  body: string
  etag: string | null
  validatedAt: number
}

interface ParsedHttp {
  hasHeaders: boolean
  status: number | null
  headers: Map<string, string>
  body: string
}

/**
 * Parses `gh api --include` stdout (status line + headers + blank line + body).
 * If stdout does not start with an `HTTP/` status line (for example, test doubles that return raw JSON),
 * treats stdout directly as a 200 response body so existing unit tests keep working unchanged.
 */
export function parseIncludedHttp(stdout: string): ParsedHttp {
  if (!stdout.startsWith('HTTP/')) {
    return { hasHeaders: false, status: null, headers: new Map(), body: stdout }
  }
  // Proxy/redirect chains can emit multiple HTTP header blocks; advance to the final block.
  let offset = 0
  let status: number | null = null
  const headers = new Map<string, string>()

  while (stdout.startsWith('HTTP/', offset)) {
    const crlf = stdout.indexOf('\r\n\r\n', offset)
    const lf = stdout.indexOf('\n\n', offset)
    let splitAt = -1
    let sepLen = 0
    if (crlf >= 0 && (lf < 0 || crlf < lf)) {
      splitAt = crlf
      sepLen = 4
    } else if (lf >= 0) {
      splitAt = lf
      sepLen = 2
    }
    const headerBlock = splitAt >= 0 ? stdout.slice(offset, splitAt) : stdout.slice(offset)
    const lines = headerBlock.split(/\r?\n/)
    const statusMatch = /^HTTP\/\S+\s+(\d{3})\b/.exec(lines[0] ?? '')
    status = statusMatch ? Number(statusMatch[1]) : null
    headers.clear()
    for (let i = 1; i < lines.length; i += 1) {
      const line = lines[i]!
      const colon = line.indexOf(':')
      if (colon <= 0) continue
      const key = line.slice(0, colon).trim().toLowerCase()
      const value = line.slice(colon + 1).trim()
      if (key) headers.set(key, value)
    }
    if (splitAt < 0) {
      return { hasHeaders: true, status, headers, body: '' }
    }
    offset = splitAt + sepLen
    // Only loop past 1xx/3xx redirect blocks if another HTTP/ block immediately follows.
    if (status !== null && status >= 200 && status !== 301 && status !== 302 && status !== 307 && status !== 308) break
  }

  return { hasHeaders: true, status, headers, body: stdout.slice(offset) }
}

const parseIntegerHeader = (headers: Map<string, string>, name: string): number | null => {
  const raw = headers.get(name)?.trim()
  if (!raw || !/^\d+$/.test(raw)) return null
  const parsed = Number(raw)
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null
}

/** Parses RFC 9110 `Retry-After` (delta seconds or HTTP-date) into an epoch timestamp in ms, or null if absent/invalid. */
export function parseRetryAfter(headers: Map<string, string>, at: number): number | null {
  const raw = headers.get('retry-after')?.trim()
  if (!raw) return null
  if (/^\d+$/.test(raw)) {
    const seconds = Number(raw)
    if (!Number.isSafeInteger(seconds) || seconds < 0) return null
    return at + seconds * 1000
  }
  const parsedDate = Date.parse(raw)
  return Number.isFinite(parsedDate) ? parsedDate : null
}

/** Prefix to invalidate on mutating writes: e.g., `repos/o/r/pulls/7/reviews` -> `repos/o/r/pulls/7`. */
function invalidationPrefix(path: string): string {
  const clean = path.split('?')[0] ?? path
  const pullMatch = /^(repos\/[^/]+\/[^/]+\/pulls\/\d+)(?:\/|$)/.exec(clean)
  if (pullMatch) return pullMatch[1]!
  const repoMatch = /^(repos\/[^/]+\/[^/]+)(?:\/|$)/.exec(clean)
  if (repoMatch) return repoMatch[1]!
  return clean
}

function scrubFirstLine(text: string): string {
  return text.replace(TOKEN_RE, '[token]').trim().split('\n')[0] ?? ''
}

export function createGitHubRestClient(gh: GhCall, options: GitHubRestClientOptions = {}): GitHubRestClient {
  const now = options.now ?? Date.now
  const maxConcurrent = Math.max(1, options.maxConcurrent ?? DEFAULT_MAX_CONCURRENT)
  const reserveQuota = Math.max(0, options.reserveQuota ?? DEFAULT_RESERVE_QUOTA)
  const backgroundFreshMs = Math.max(0, options.backgroundFreshMs ?? DEFAULT_BACKGROUND_FRESH_MS)
  const interactiveFreshMs = Math.max(0, options.interactiveFreshMs ?? DEFAULT_INTERACTIVE_FRESH_MS)
  const maxCacheEntries = Math.max(16, options.maxCacheEntries ?? DEFAULT_MAX_CACHE_ENTRIES)

  const cache = new Map<string, CacheEntry>()
  const inFlightGets = new Map<string, Promise<string>>()
  const interactiveQueue: (() => void)[] = []
  const backgroundQueue: (() => void)[] = []
  let active = 0

  let limit: number | null = null
  let remaining: number | null = null
  let resetAt: number | null = null
  let coreBlockedUntil: number | null = null
  let secondaryBlockedUntil: number | null = null

  let networkCalls = 0
  let coalesced = 0
  let cacheHits = 0
  let etag304Hits = 0
  let backgroundShed = 0

  const activeBlockedUntil = (): number | null => {
    if (coreBlockedUntil === null) return secondaryBlockedUntil
    if (secondaryBlockedUntil === null) return coreBlockedUntil
    return Math.max(coreBlockedUntil, secondaryBlockedUntil)
  }

  const refreshWindow = (at: number) => {
    if (resetAt !== null && at >= resetAt) {
      remaining = null
      resetAt = null
      if (coreBlockedUntil !== null && at >= coreBlockedUntil) coreBlockedUntil = null
    }
    if (coreBlockedUntil !== null && at >= coreBlockedUntil) {
      coreBlockedUntil = null
    }
    if (secondaryBlockedUntil !== null && at >= secondaryBlockedUntil) {
      secondaryBlockedUntil = null
    }
  }

  const recordHeaders = (headers: Map<string, string>, at: number) => {
    const hdrLimit = parseIntegerHeader(headers, 'x-ratelimit-limit')
    const hdrRemaining = parseIntegerHeader(headers, 'x-ratelimit-remaining')
    const hdrReset = parseIntegerHeader(headers, 'x-ratelimit-reset')
    const retryAfterAt = parseRetryAfter(headers, at)
    if (hdrLimit !== null) limit = hdrLimit
    if (hdrRemaining !== null) remaining = hdrRemaining
    if (hdrReset !== null) resetAt = hdrReset * 1000
    if (hdrRemaining === 0) {
      coreBlockedUntil = Math.max(coreBlockedUntil ?? 0, resetAt ?? at + DEFAULT_BREAKER_FALLBACK_MS)
    }
    // Always honor Retry-After regardless of X-RateLimit-Remaining (GitHub secondary rate limits keep remaining > 0).
    if (retryAfterAt !== null && retryAfterAt > at) {
      secondaryBlockedUntil = Math.max(secondaryBlockedUntil ?? 0, retryAfterAt)
    }
  }

  const tripBreaker = (
    at: number,
    details: { headers?: Map<string, string>; status?: number | null; text?: string; retryAfterMs?: number } = {},
  ) => {
    if (details.headers) recordHeaders(details.headers, at)
    const retryAfterAt = details.headers ? parseRetryAfter(details.headers, at) : null
    if (details.retryAfterMs !== undefined && Number.isFinite(details.retryAfterMs) && details.retryAfterMs > 0) {
      secondaryBlockedUntil = Math.max(secondaryBlockedUntil ?? 0, at + details.retryAfterMs)
    }
    const isSecondary =
      details.status === 429
      || (retryAfterAt !== null && remaining !== 0)
      || (details.retryAfterMs !== undefined && details.retryAfterMs > 0 && remaining !== 0)
      || (details.text !== undefined && SECONDARY_RATE_LIMIT_RE.test(details.text) && remaining !== 0)
    if (isSecondary) {
      const until = retryAfterAt !== null && retryAfterAt > at ? retryAfterAt : at + DEFAULT_BREAKER_FALLBACK_MS
      secondaryBlockedUntil = Math.max(secondaryBlockedUntil ?? 0, until)
      return
    }
    remaining = 0
    const until = resetAt ?? at + DEFAULT_BREAKER_FALLBACK_MS
    coreBlockedUntil = Math.max(coreBlockedUntil ?? 0, until)
    resetAt = Math.max(resetAt ?? 0, coreBlockedUntil)
  }

  const cachePut = (key: string, entry: CacheEntry) => {
    if (cache.has(key)) cache.delete(key)
    cache.set(key, entry)
    while (cache.size > maxCacheEntries) {
      const oldest = cache.keys().next().value
      if (oldest === undefined) break
      cache.delete(oldest)
    }
  }

  const cacheGet = (key: string): CacheEntry | undefined => {
    const entry = cache.get(key)
    if (!entry) return undefined
    // Touch for LRU ordering.
    cache.delete(key)
    cache.set(key, entry)
    return entry
  }

  const acquire = (priority: 'interactive' | 'background'): Promise<void> => {
    if (active < maxConcurrent) {
      active += 1
      return Promise.resolve()
    }
    return new Promise((resolve) => {
      const queue = priority === 'interactive' ? interactiveQueue : backgroundQueue
      queue.push(() => {
        active += 1
        resolve()
      })
    })
  }

  const release = () => {
    active -= 1
    const next = interactiveQueue.shift() ?? backgroundQueue.shift()
    if (next) next()
  }

  const isRateLimited = (): boolean => {
    const at = now()
    refreshWindow(at)
    const blocked = activeBlockedUntil()
    return blocked !== null && at < blocked
  }

  const canRunBackground = (): boolean => {
    const at = now()
    refreshWindow(at)
    const blocked = activeBlockedUntil()
    if (blocked !== null && at < blocked) return false
    if (remaining !== null && remaining <= reserveQuota) return false
    return true
  }

  const resetLabel = (at: number): string => {
    const target = activeBlockedUntil() ?? resetAt
    if (!target || target <= at) return 'shortly'
    const seconds = Math.max(1, Math.ceil((target - at) / 1000))
    return seconds >= 60 ? `in ~${Math.ceil(seconds / 60)}m` : `in ${seconds}s`
  }

  const recordRateLimit = (details: { stderr?: string; stdout?: string; headers?: Map<string, string>; retryAfterMs?: number }): boolean => {
    const at = now()
    refreshWindow(at)
    const parsed = details.stdout ? parseIncludedHttp(details.stdout) : null
    const merged = new Map<string, string>()
    if (parsed?.hasHeaders) {
      for (const [k, v] of parsed.headers) merged.set(k.toLowerCase(), v)
    }
    if (details.headers) {
      for (const [k, v] of details.headers) merged.set(k.toLowerCase(), v)
    }
    if (merged.size > 0) recordHeaders(merged, at)
    const combined = `${details.stderr ?? ''}\n${details.stdout ?? ''}`
    const retryAfterAt = merged.size > 0 ? parseRetryAfter(merged, at) : null
    const isLimited =
      (retryAfterAt !== null && retryAfterAt > at)
      || (details.retryAfterMs !== undefined && Number.isFinite(details.retryAfterMs) && details.retryAfterMs > 0)
      || parsed?.status === 429
      || (parsed?.status === 403 && (remaining === 0 || merged.has('retry-after') || RATE_LIMIT_RE.test(combined)))
      || RATE_LIMIT_RE.test(combined)
    if (!isLimited) return false
    tripBreaker(at, {
      ...(merged.size > 0 ? { headers: merged } : {}),
      status: parsed?.status ?? null,
      text: combined,
      ...(details.retryAfterMs !== undefined ? { retryAfterMs: details.retryAfterMs } : {}),
    })
    const blocked = activeBlockedUntil()
    if (blocked !== null) {
      options.log?.(`GitHub rate limit recorded; pausing until ${new Date(blocked).toISOString()}.`)
    }
    return true
  }

  const checkGuard = (priority: 'interactive' | 'background', at: number) => {
    refreshWindow(at)
    const blocked = activeBlockedUntil()
    if (blocked !== null && at < blocked) {
      if (priority === 'background') backgroundShed += 1
      throw new GitHubRateLimitError(`GitHub REST API rate limit reached; resets ${resetLabel(at)}.`, {
        resetAt: blocked,
        remaining: remaining ?? 0,
        backgroundShed: priority === 'background',
      })
    }
    if (priority === 'background' && remaining !== null && remaining <= reserveQuota) {
      backgroundShed += 1
      throw new GitHubRateLimitError(
        `GitHub REST quota reserve active (${remaining} remaining <= ${reserveQuota} reserve); background poll deferred until reset ${resetLabel(at)}.`,
        { resetAt, remaining, backgroundShed: true },
      )
    }
  }

  const runGuarded = async <T>(priority: 'interactive' | 'background', task: () => Promise<T>): Promise<T> => {
    checkGuard(priority, now())
    await acquire(priority)
    try {
      checkGuard(priority, now())
      return await task()
    } finally {
      release()
    }
  }

  const toGhError = (outcome: Exclude<GhOutcome, { kind: 'done' }>): Error => {
    if (outcome.kind === 'missing') return new Error(GITHUB_SETUP.missing)
    if (outcome.kind === 'timeout') return new Error(`gh did not answer within ${Math.round(outcome.ms / 1000)} seconds.`)
    if (outcome.code === 4 || AUTH_ERROR_RE.test(outcome.stderr)) return new Error(GITHUB_SETUP['signed-out'])
    const said = scrubFirstLine(outcome.stderr || outcome.stdout)
    return new Error(said ? `gh said: ${said}` : 'gh failed without saying why.')
  }

  const executeGet = async (
    path: string,
    priority: 'interactive' | 'background',
    fresh: boolean,
    timeoutMs?: number,
  ): Promise<string> => {
    const at = now()
    refreshWindow(at)
    const cached = cacheGet(path)

    // Serve fresh cached response without any network call.
    if (cached && !fresh) {
      const ttl = priority === 'background' ? backgroundFreshMs : interactiveFreshMs
      if (at - cached.validatedAt < ttl) {
        cacheHits += 1
        return cached.body
      }
    }

    // Hard circuit breaker: never spawn gh while known rate-limited.
    const blockedNow = activeBlockedUntil()
    if (blockedNow !== null && at < blockedNow) {
      if (priority === 'background') {
        backgroundShed += 1
        if (cached) return cached.body
      }
      throw new GitHubRateLimitError(`GitHub REST API rate limit reached; resets ${resetLabel(at)}.`, {
        resetAt: blockedNow,
        remaining: remaining ?? 0,
        backgroundShed: priority === 'background',
      })
    }

    // Quota reserve guard: shed background polls when remaining quota drops to/below reserve.
    if (priority === 'background' && remaining !== null && remaining <= reserveQuota) {
      backgroundShed += 1
      if (cached) return cached.body
      throw new GitHubRateLimitError(
        `GitHub REST quota reserve active (${remaining} remaining <= ${reserveQuota} reserve); background poll deferred until reset ${resetLabel(at)}.`,
        { resetAt, remaining, backgroundShed: true },
      )
    }

    // Coalesce concurrent identical GET requests onto one in-flight call.
    const existing = inFlightGets.get(path)
    if (existing) {
      coalesced += 1
      return existing
    }

    const work = (async () => {
      await acquire(priority)
      try {
        // Re-check circuit breaker after waiting in concurrency queue.
        const runAt = now()
        refreshWindow(runAt)
        const blockedAtRun = activeBlockedUntil()
        if (blockedAtRun !== null && runAt < blockedAtRun) {
          if (priority === 'background') {
            backgroundShed += 1
            if (cached) return cached.body
          }
          throw new GitHubRateLimitError(`GitHub REST API rate limit reached; resets ${resetLabel(runAt)}.`, {
            resetAt: blockedAtRun,
            remaining: remaining ?? 0,
            backgroundShed: priority === 'background',
          })
        }
        if (priority === 'background' && remaining !== null && remaining <= reserveQuota) {
          backgroundShed += 1
          if (cached) return cached.body
          throw new GitHubRateLimitError(
            `GitHub REST quota reserve active (${remaining} remaining <= ${reserveQuota} reserve); background poll deferred.`,
            { resetAt, remaining, backgroundShed: true },
          )
        }

        const args = ['api', '--hostname', 'github.com', '--include']
        if (cached?.etag) args.push('-H', `If-None-Match: ${cached.etag}`)
        args.push(path)

        networkCalls += 1
        const outcome = await gh(args, undefined, timeoutMs === undefined ? (options.timeoutMs === undefined ? undefined : { timeoutMs: options.timeoutMs }) : { timeoutMs })
        const doneAt = now()

        if (outcome.kind !== 'done') {
          const parsedFail = outcome.kind === 'failed' ? parseIncludedHttp(outcome.stdout) : null
          if (parsedFail?.hasHeaders) recordHeaders(parsedFail.headers, doneAt)
          const failedText = outcome.kind === 'failed' ? `${outcome.stderr}\n${outcome.stdout}` : ''
          if (
            outcome.kind === 'failed'
            && (RATE_LIMIT_RE.test(failedText) || parsedFail?.status === 429 || (parsedFail?.status === 403 && (remaining === 0 || parsedFail.headers.has('retry-after'))))
          ) {
            tripBreaker(doneAt, {
              ...(parsedFail?.hasHeaders ? { headers: parsedFail.headers } : {}),
              status: parsedFail?.status ?? null,
              text: failedText,
            })
            const blocked = activeBlockedUntil()!
            options.log?.(`GitHub REST rate limit hit on GET ${path}; pausing until ${new Date(blocked).toISOString()}.`)
            if (priority === 'background' && cached) return cached.body
            throw new GitHubRateLimitError(toGhError(outcome).message, { resetAt: blocked, remaining: remaining ?? 0, backgroundShed: priority === 'background' })
          }
          throw toGhError(outcome)
        }

        const parsed = parseIncludedHttp(outcome.stdout)
        if (parsed.hasHeaders) recordHeaders(parsed.headers, doneAt)

        if (parsed.status === 304 && cached) {
          etag304Hits += 1
          cachePut(path, { body: cached.body, etag: parsed.headers.get('etag') ?? cached.etag, validatedAt: doneAt })
          return cached.body
        }

        if (
          parsed.status !== null
          && (parsed.status === 429 || (parsed.status === 403 && (remaining === 0 || RATE_LIMIT_RE.test(parsed.body) || parsed.headers.has('retry-after'))))
        ) {
          tripBreaker(doneAt, { headers: parsed.headers, status: parsed.status, text: parsed.body })
          const blocked = activeBlockedUntil()!
          if (priority === 'background' && cached) return cached.body
          throw new GitHubRateLimitError(`GitHub REST API rate limit reached; resets ${resetLabel(doneAt)}.`, {
            resetAt: blocked,
            remaining: remaining ?? 0,
            backgroundShed: priority === 'background',
          })
        }

        const etag = parsed.headers.get('etag') ?? null
        cachePut(path, { body: parsed.body, etag, validatedAt: doneAt })
        return parsed.body
      } finally {
        release()
      }
    })().finally(() => {
      if (inFlightGets.get(path) === work) inFlightGets.delete(path)
    })

    inFlightGets.set(path, work)
    return work
  }

  const invalidate = (prefix?: string) => {
    if (!prefix) {
      cache.clear()
      return
    }
    for (const key of cache.keys()) {
      if (key === prefix || key.startsWith(`${prefix}/`) || key.startsWith(`${prefix}?`)) cache.delete(key)
    }
  }

  const api: HostApi = async (call: ApiCall): Promise<string> => {
    const method = call.method ?? 'GET'
    if (method === 'GET' && call.body === undefined) {
      return executeGet(call.path, call.priority ?? 'interactive', call.fresh === true)
    }
    // Mutating requests are always interactive and invalidate cached reads for the affected resource.
    const at = now()
    refreshWindow(at)
    const blockedNow = activeBlockedUntil()
    if (blockedNow !== null && at < blockedNow) {
      throw new GitHubRateLimitError(`GitHub REST API rate limit reached; resets ${resetLabel(at)}.`, { resetAt: blockedNow, remaining: remaining ?? 0 })
    }
    await acquire('interactive')
    try {
      const args = ['api', '--hostname', 'github.com', '--include', '--method', method, call.path, ...(call.body === undefined ? [] : ['--input', '-'])]
      const input = call.body === undefined ? undefined : JSON.stringify(call.body)
      networkCalls += 1
      const outcome = await gh(args, input, options.timeoutMs === undefined ? undefined : { timeoutMs: options.timeoutMs })
      const doneAt = now()
      if (outcome.kind !== 'done') {
        const parsedFail = outcome.kind === 'failed' ? parseIncludedHttp(outcome.stdout) : null
        if (parsedFail?.hasHeaders) recordHeaders(parsedFail.headers, doneAt)
        const failedText = outcome.kind === 'failed' ? `${outcome.stderr}\n${outcome.stdout}` : ''
        if (
          outcome.kind === 'failed'
          && (RATE_LIMIT_RE.test(failedText) || parsedFail?.status === 429 || (parsedFail?.status === 403 && (remaining === 0 || parsedFail.headers.has('retry-after'))))
        ) {
          tripBreaker(doneAt, {
            ...(parsedFail?.hasHeaders ? { headers: parsedFail.headers } : {}),
            status: parsedFail?.status ?? null,
            text: failedText,
          })
          throw new GitHubRateLimitError(toGhError(outcome).message, { resetAt: activeBlockedUntil(), remaining: remaining ?? 0 })
        }
        throw toGhError(outcome)
      }
      const parsed = parseIncludedHttp(outcome.stdout)
      if (parsed.hasHeaders) recordHeaders(parsed.headers, doneAt)
      if (
        parsed.status !== null
        && (parsed.status === 429 || (parsed.status === 403 && (remaining === 0 || RATE_LIMIT_RE.test(parsed.body) || parsed.headers.has('retry-after'))))
      ) {
        tripBreaker(doneAt, { headers: parsed.headers, status: parsed.status, text: parsed.body })
        throw new GitHubRateLimitError(`GitHub REST API rate limit reached; resets ${resetLabel(doneAt)}.`, {
          resetAt: activeBlockedUntil(),
          remaining: remaining ?? 0,
        })
      }
      invalidate(invalidationPrefix(call.path))
      return parsed.body
    } finally {
      release()
    }
  }

  return {
    api,
    get: (path, opts) => executeGet(path, opts?.priority ?? 'interactive', opts?.fresh === true, opts?.timeoutMs),
    canRunBackground,
    isRateLimited,
    recordRateLimit,
    runGuarded,
    invalidate,
    stats: () => {
      refreshWindow(now())
      return {
        networkCalls,
        coalesced,
        cacheHits,
        etag304Hits,
        backgroundShed,
        remaining,
        limit,
        resetAt,
        blockedUntil: activeBlockedUntil(),
        secondaryBlockedUntil,
        inFlight: inFlightGets.size,
        cacheSize: cache.size,
      }
    },
  }
}

import { timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { IntegrationHost } from './integration-host.ts'
import { runCommand } from './commands.ts'

export type GitHubOperatorCode = 'invalid' | 'forbidden' | 'unauthorized' | 'stale' | 'unavailable' | 'not-found' | 'conflict' | 'cancelled'
export interface GitHubOperatorSeat {
  home: string
  dataRoot: string
  integrations: IntegrationHost
  epoch?: string
}
export type GitHubConfirm = (prompt: string, signal: AbortSignal) => Promise<boolean>

const MAX_BODY = 2048
const REPO = /^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9_.-]+$/
const SHA = /^[a-f0-9]{40}$/
const statusFor: Record<GitHubOperatorCode, number> = {
  invalid: 400, forbidden: 403, unauthorized: 401, stale: 409, unavailable: 503, 'not-found': 404, conflict: 409, cancelled: 409,
}

type ParsedRequest =
  | { v: 1; action: 'refresh' }
  | { v: 1; action: 'pull'; op: 'open' | 'review' | 'start' | 'retry'; repo: string; number: number; head: string }
  | { v: 1; action: 'issue'; op: 'open' | 'queue' | 'follow-up' | 'close'; repo: string; number: number; reason?: 'completed' | 'not-planned'; preview?: boolean }

function parseRequest(body: unknown): ParsedRequest | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null
  const v = body as Record<string, unknown>
  if (v.v !== 1) return null
  const keys = Object.keys(v)
  if (v.action === 'refresh') return keys.length === 2 ? { v: 1, action: 'refresh' } : null
  const validRepo = typeof v.repo === 'string' && v.repo.length <= 200 && REPO.test(v.repo) && !v.repo.includes('..') && !v.repo.endsWith('/.')
  const validNum = typeof v.number === 'number' && Number.isSafeInteger(v.number) && v.number >= 1 && v.number <= 1_000_000_000
  if (!validRepo || !validNum) return null
  if (v.action === 'pull') {
    if (keys.length !== 6 || !['open', 'review', 'start', 'retry'].includes(String(v.op)) || typeof v.head !== 'string' || !SHA.test(v.head)) return null
    return { v: 1, action: 'pull', op: v.op as 'open' | 'review' | 'start' | 'retry', repo: v.repo as string, number: v.number as number, head: v.head }
  }
  if (v.action === 'issue') {
    if (!['open', 'queue', 'follow-up', 'close'].includes(String(v.op))) return null
    const allowed = new Set(['v', 'action', 'op', 'repo', 'number', ...(v.op === 'close' ? ['reason'] : []), ...(v.op !== 'open' ? ['preview'] : [])])
    if (keys.some(k => !allowed.has(k))) return null
    if (v.reason !== undefined && v.reason !== 'completed' && v.reason !== 'not-planned') return null
    if (v.preview !== undefined && typeof v.preview !== 'boolean') return null
    return {
      v: 1, action: 'issue', op: v.op as 'open' | 'queue' | 'follow-up' | 'close', repo: v.repo as string, number: v.number as number,
      ...(v.reason !== undefined ? { reason: v.reason as 'completed' | 'not-planned' } : {}),
      ...(v.preview !== undefined ? { preview: v.preview as boolean } : {}),
    }
  }
  return null
}

/** Narrow authenticated loopback endpoint for exact GitHub refresh, PR/review handoffs, and confirmed issue actions. */
export function githubOperatorHttp(token: string, capture: () => GitHubOperatorSeat | null, confirm?: GitHubConfirm, inputTimeoutMs = 2000) {
  const expected = Buffer.from(`Bearer ${token}`)
  return (request: IncomingMessage, response: ServerResponse): boolean => {
    if (request.url !== '/integrations/github/action') return false
    const reply = (status: number, body: object) => {
      if (response.destroyed || response.writableEnded) return
      let json = JSON.stringify(body)
      if (status === 200 && json.includes(token)) { status = 503; json = JSON.stringify({ ok: false, error: { code: 'unavailable' } }) }
      response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'connection': 'close' }).end(json)
    }
    const refuse = (code: GitHubOperatorCode, status = statusFor[code]) => { reply(status, { ok: false, error: { code } }); return true }
    const { localPort, remoteAddress } = request.socket
    if (request.headers.origin !== undefined || (remoteAddress !== '127.0.0.1' && remoteAddress !== '::ffff:127.0.0.1')
      || (request.headers.host !== `127.0.0.1:${localPort}` && request.headers.host !== `localhost:${localPort}`)) return refuse('forbidden')
    if (request.method !== 'POST') return refuse('invalid', 405)
    const actual = Buffer.from(request.headers.authorization ?? '')
    if (!token || actual.length !== expected.length || !timingSafeEqual(actual, expected)) return refuse('unauthorized')
    let seat: GitHubOperatorSeat
    try {
      const current = capture()
      if (!current || !current.home || !current.dataRoot || request.headers['x-hobkin-home'] !== encodeURIComponent(current.home)
        || request.headers['x-hobkin-data-root'] !== encodeURIComponent(current.dataRoot)) return refuse('stale')
      seat = { ...current }
    } catch { return refuse('stale') }
    if (request.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== 'application/json') return refuse('invalid', 415)
    if (Number(request.headers['content-length']) > MAX_BODY) return refuse('invalid', 413)

    const stop = new AbortController()
    const guard = () => {
      const current = capture()
      if (stop.signal.aborted || response.destroyed || !current || current.home !== seat.home || current.dataRoot !== seat.dataRoot || current.integrations !== seat.integrations || current.epoch !== seat.epoch) {
        throw Error('Stale GitHub seat')
      }
    }
    const githubSlice = () => (typeof seat.integrations.slice === 'function' ? seat.integrations.slice('github') : seat.integrations.slices().github)
    const loginOf = () => {
      const slice = githubSlice() as { login?: string | null } | undefined
      return slice?.login ?? null
    }
    const accountSwitched = (beforeLogin: string | null) => {
      if (!beforeLogin) return false
      const afterLogin = loginOf()
      return Boolean(afterLogin && beforeLogin !== afterLogin)
    }
    const githubRunning = () => seat.integrations.catalog().some(item => item.id === 'github' && item.running)

    let reading = true, bytes = 0
    const chunks: Buffer[] = []
    const finishReading = () => { reading = false; clearTimeout(timer); chunks.length = 0 }
    const timer = setTimeout(() => { finishReading(); refuse('invalid', 408) }, inputTimeoutMs)
    response.once('close', () => { finishReading(); stop.abort() })
    request.once('error', () => { finishReading(); stop.abort(); refuse('invalid') })
    request.on('data', (chunk: Buffer) => {
      if (!reading) return
      bytes += chunk.length
      if (bytes > MAX_BODY) { finishReading(); refuse('invalid', 413); return }
      chunks.push(chunk)
    })
    request.once('end', () => {
      if (!reading) return
      const text = Buffer.concat(chunks, bytes).toString('utf8')
      finishReading()
      let raw: unknown
      try { raw = JSON.parse(text) } catch { refuse('invalid'); return }
      const parsed = parseRequest(raw)
      if (!parsed) { refuse('invalid'); return }
      void (async () => {
        try {
          guard()
          if (!githubRunning()) { refuse('unavailable'); return }
          const beforeLogin = parsed.action === 'issue' && (parsed.op === 'open' || parsed.preview) ? null : loginOf()
          if (parsed.action === 'refresh') {
            const res = await runCommand(seat.integrations.handlers(), 'github.refresh', {}, seat.integrations.hooks('window'))
            guard()
            if (!res.ok) { refuse('unavailable'); return }
            const after = githubSlice() as { connection?: string; refreshedAt?: string | null; login?: string | null; error?: string | null } | undefined
            if (beforeLogin && after?.login && beforeLogin !== after.login) { refuse('stale'); return }
            reply(200, { ok: true, home: seat.home, action: 'refresh', connection: after?.connection ?? 'unknown', refreshedAt: after?.refreshedAt ?? null, error: after?.error ?? null })
            return
          }
          if (parsed.action === 'pull') {
            const read = await seat.integrations.readOperatorCollection('github', 'github.pulls.v1', { op: 'show', repo: parsed.repo, number: parsed.number, head: parsed.head }, guard)
            guard()
            if (!read.ok) { refuse(read.error.code === 'not-found' ? 'not-found' : read.error.code); return }
            const data = read.data as { connection: string; pull?: { repo: string; number: number; head: string; url: string | null; reviewId: string | null; ai: string; aiOnly: boolean; reviewHead: string | null } }
            const pull = data.pull
            if (data.connection !== 'connected' || !pull || pull.head !== parsed.head || pull.repo.toLowerCase() !== parsed.repo.toLowerCase() || pull.number !== parsed.number) { refuse('not-found'); return }
            if (accountSwitched(beforeLogin)) { refuse('stale'); return }
            if (parsed.op === 'open') {
              if (!pull.url) { refuse('unavailable'); return }
              reply(200, { ok: true, home: seat.home, action: 'pull', op: 'open', status: 'handoff', repo: pull.repo, number: pull.number, head: pull.head, url: pull.url })
              return
            }
            if (parsed.op === 'review') {
              if (pull.ai !== 'ready' || pull.reviewHead !== pull.head || !pull.reviewId) { refuse('conflict'); return }
              reply(200, { ok: true, home: seat.home, action: 'pull', op: 'review', status: 'ready', repo: pull.repo, number: pull.number, head: pull.head, reviewId: pull.reviewId, command: `hobkin open review ${pull.reviewId} --repo ${pull.repo} --head ${pull.head} --layer #${pull.number}` })
              return
            }
            if (parsed.op === 'start') {
              if (pull.ai !== 'none' || pull.aiOnly || !pull.reviewId) { refuse('conflict'); return }
              reply(200, { ok: true, home: seat.home, action: 'pull', op: 'start', status: 'handoff', repo: pull.repo, number: pull.number, head: pull.head, reviewId: pull.reviewId, command: `hobkin reviews prepare ${pull.reviewId} --head ${pull.head}` })
              return
            }
            if (pull.ai !== 'failed' || pull.aiOnly || !pull.reviewId) { refuse('conflict'); return }
            reply(200, { ok: true, home: seat.home, action: 'pull', op: 'retry', status: 'handoff', repo: pull.repo, number: pull.number, head: pull.head, reviewId: pull.reviewId, command: `hobkin reviews refresh ${pull.reviewId} --head ${pull.head}` })
            return
          }

          // Issue actions
          const readIssue = async () => {
            const read = await seat.integrations.readOperatorCollection('github', 'github.issues.v1', { op: 'show', repo: parsed.repo, number: parsed.number }, guard)
            if (!read.ok) return { ok: false as const, code: read.error.code }
            const data = read.data as { connection: string; issue?: { repo: string; number: number; title: string; url: string; work: { slug: string; project: string; item: string; state: string; deploy: string | null; pr: string | null } | null; actions: string[]; close: { reasons: string[]; warning: string | null } } }
            if (data.connection !== 'connected' || !data.issue || data.issue.repo.toLowerCase() !== parsed.repo.toLowerCase() || data.issue.number !== parsed.number) return { ok: false as const, code: 'not-found' as const }
            return { ok: true as const, issue: data.issue }
          }
          const initial = await readIssue()
          guard()
          if (!initial.ok) { refuse(initial.code); return }
          const issue = initial.issue
          if (parsed.op === 'open') {
            reply(200, {
              ok: true, home: seat.home, action: 'issue', op: 'open', status: 'handoff',
              repo: issue.repo, number: issue.number, url: issue.url,
              work: issue.work ? { slug: issue.work.slug, item: issue.work.item, state: issue.work.state } : null,
              pr: issue.work?.pr ?? null,
            })
            return
          }
          if (parsed.op === 'queue') {
            if (issue.work !== null && !issue.actions.includes('add')) {
              reply(200, { ok: true, home: seat.home, action: 'issue', op: 'queue', status: 'already-queued', repo: issue.repo, number: issue.number, work: issue.work, applied: false })
              return
            }
            if (!issue.actions.includes('add')) { refuse('conflict'); return }
            if (parsed.preview) {
              reply(200, { ok: true, home: seat.home, action: 'issue', op: 'queue', status: 'preview', repo: issue.repo, number: issue.number, work: issue.work, applied: false })
              return
            }
            if (!confirm) { refuse('unavailable'); return }
            const approved = await confirm(`Queue GitHub issue ${issue.repo}#${issue.number} in Work?`, stop.signal)
            guard()
            if (!approved) { refuse('cancelled'); return }
            if (accountSwitched(beforeLogin)) { refuse('stale'); return }
            const againCheck = await readIssue()
            if (!againCheck.ok || !againCheck.issue.actions.includes('add')) { refuse('stale'); return }
            const added = await runCommand(seat.integrations.handlers(), 'github.issue.add', { repo: issue.repo, number: issue.number }, seat.integrations.hooks('window'))
            guard()
            if (!added.ok) { refuse('unavailable'); return }
            const updated = await readIssue()
            reply(200, { ok: true, home: seat.home, action: 'issue', op: 'queue', status: 'queued', repo: issue.repo, number: issue.number, message: (added.value as { message?: string })?.message ?? 'Queued.', work: updated.ok ? updated.issue.work : null, applied: true })
            return
          }
          if (parsed.op === 'follow-up') {
            if (!issue.actions.includes('again')) { refuse('conflict'); return }
            if (parsed.preview) {
              reply(200, { ok: true, home: seat.home, action: 'issue', op: 'follow-up', status: 'preview', repo: issue.repo, number: issue.number, work: issue.work, applied: false })
              return
            }
            if (!confirm) { refuse('unavailable'); return }
            const approved = await confirm(`Queue a follow-up Work item for ${issue.repo}#${issue.number}?`, stop.signal)
            guard()
            if (!approved) { refuse('cancelled'); return }
            if (accountSwitched(beforeLogin)) { refuse('stale'); return }
            const againCheck = await readIssue()
            if (!againCheck.ok || !againCheck.issue.actions.includes('again')) { refuse('stale'); return }
            const added = await runCommand(seat.integrations.handlers(), 'github.issue.add', { repo: issue.repo, number: issue.number, again: true }, seat.integrations.hooks('window'))
            guard()
            if (!added.ok) { refuse('unavailable'); return }
            const updated = await readIssue()
            reply(200, { ok: true, home: seat.home, action: 'issue', op: 'follow-up', status: 'follow-up-queued', repo: issue.repo, number: issue.number, message: (added.value as { message?: string })?.message ?? 'Queued follow-up.', work: updated.ok ? updated.issue.work : null, applied: true })
            return
          }

          // Close
          const closeReason = parsed.reason ?? 'completed'
          const warning = issue.close.warning
          if (parsed.preview) {
            reply(200, { ok: true, home: seat.home, action: 'issue', op: 'close', status: 'preview', repo: issue.repo, number: issue.number, reason: closeReason, warning, applied: false })
            return
          }
          if (!confirm) { refuse('unavailable'); return }
          const prompt = `Close GitHub issue ${issue.repo}#${issue.number} as ${closeReason}?${warning ? ` ${warning}` : ''}`
          const approved = await confirm(prompt, stop.signal)
          guard()
          if (!approved) { refuse('cancelled'); return }
          if (accountSwitched(beforeLogin)) { refuse('stale'); return }
          const recheck = await readIssue()
          if (!recheck.ok) { refuse('stale'); return }
          const closed = await runCommand(seat.integrations.handlers(), 'github.issue.close', { repo: issue.repo, number: issue.number, reason: closeReason }, seat.integrations.hooks('window'))
          guard()
          if (!closed.ok) { refuse('unavailable'); return }
          reply(200, { ok: true, home: seat.home, action: 'issue', op: 'close', status: 'closed', repo: issue.repo, number: issue.number, reason: closeReason, warning, message: (closed.value as { message?: string })?.message ?? 'Closed.', applied: true })
        } catch {
          refuse(stop.signal.aborted ? 'cancelled' : 'stale')
        }
      })()
    })
    return true
  }
}

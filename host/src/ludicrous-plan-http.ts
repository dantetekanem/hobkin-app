import { timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { LudicrousPlan, LudicrousRun, LudicrousState } from '#shared/protocol/ludicrous.ts'

/** A currently installed live owner's already published screen view. No planner or refresh callback. */
export interface LudicrousPlanSeat {
  home: string
  epoch: string
  state: LudicrousState | undefined
}

const idPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/
const areaPattern = /^[a-z0-9][a-z0-9-]{0,40}$/
const controls = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u
const id = (value: string, pattern = idPattern) => typeof value === 'string' && pattern.test(value)

/** Copy every nested public field explicitly. The plan file's checks, commands and extensions aren't a CLI surface. */
export function projectPublishedPlan(plan: LudicrousPlan, title = ''): LudicrousPlan | null {
  // Bound aggregate text before constructing or serializing an oversized receipt.
  let textLength = 0
  const words = (value: string) => typeof value === 'string' && value.length <= 16384 && (textLength += value.length) <= 1024 * 1024 && !controls.test(value.replace(/[\n\t]/g, ''))
  const optionalWords = (value: string | null) => value === null || words(value)
  if (!words(title)) return null
  if (!Array.isArray(plan.areas) || !plan.areas.length || plan.areas.length > 24 || !Array.isArray(plan.questions) || plan.questions.length > 128) return null
  const areas = plan.areas.map(({ id: area, name, depends, summary }) => {
    if (!id(area, areaPattern) || !words(name) || !Array.isArray(depends) || depends.length > 24 || !depends.every(each => id(each, areaPattern)) || !optionalWords(summary)) throw Error('invalid plan')
    return { id: area, name, depends: [...depends], summary }
  })
  const areaIdSet = new Set(areas.map(area => area.id))
  if (areaIdSet.size !== areas.length || areas.some(area => area.depends.some(each => !areaIdSet.has(each)))) return null
  const questions = plan.questions.map(({ id: question, question: text, options, pick, why }) => {
    if (!id(question) || !words(text) || !id(pick) || !optionalWords(why) || !Array.isArray(options) || !options.length || options.length > 64) throw Error('invalid plan')
    const choices = options.map(({ id: option, label }) => {
      if (!id(option) || !words(label)) throw Error('invalid plan')
      return { id: option, label }
    })
    const choiceIdSet = new Set(choices.map(choice => choice.id))
    if (choiceIdSet.size !== choices.length || !choiceIdSet.has(pick)) throw Error('invalid plan')
    return { id: question, question: text, options: choices, pick, why }
  })
  if (new Set(questions.map(question => question.id)).size !== questions.length) return null
  return { areas, questions }
}

function project(run: LudicrousRun) {
  const { phase } = run
  if (run.planned !== true || !run.plan || (phase !== 'plan-ready' && phase !== 'stopped') || !id(run.id) || !id(run.slug) || typeof run.name !== 'string' || ![30, 50, 100].includes(run.tier)) return null
  const plan = projectPublishedPlan(run.plan, run.name)
  return plan && { id: run.id, slug: run.slug, name: run.name, phase, planned: true, tier: run.tier, plan }
}

/** Fixed, authenticated, loopback-only read; never dispatches a command. */
export function ludicrousPlanHttp(token: string, capture: () => LudicrousPlanSeat | null, inputTimeoutMs = 3000) {
  const expected = Buffer.from(`Bearer ${token}`)
  return (request: IncomingMessage, response: ServerResponse): boolean => {
    if (request.url !== '/ludicrous/plan/show') return false
    const reply = (status: number, body: string) => {
      if (!response.destroyed && !response.writableEnded) response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', connection: 'close' }).end(body)
      return true
    }
    const refuse = (status: number, code = 'invalid') => reply(status, JSON.stringify({ ok: false, code }))
    const { localPort, remoteAddress } = request.socket
    if (request.headers.origin !== undefined || (remoteAddress !== '127.0.0.1' && remoteAddress !== '::ffff:127.0.0.1') || (request.headers.host !== `127.0.0.1:${localPort}` && request.headers.host !== `localhost:${localPort}`)) return refuse(403)
    if (request.method !== 'POST') return refuse(405)
    const actual = Buffer.from(request.headers.authorization ?? '')
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return refuse(401)
    let pinned: LudicrousPlanSeat | null
    try { pinned = capture() } catch { return refuse(503, 'unavailable') }
    if (!pinned) return refuse(503, 'unavailable')
    if (controls.test(pinned.home) || request.headers['x-hobkin-home'] !== encodeURIComponent(pinned.home)) return refuse(409, 'stale')
    const seat = pinned
    const chunks: Buffer[] = []
    let bytes = 0, reading = true
    const stop = () => { reading = false; clearTimeout(timer) }
    const timer = setTimeout(() => { stop(); refuse(408) }, inputTimeoutMs)
    response.once('close', stop)
    request.once('error', () => { stop(); refuse(400) })
    request.on('data', (chunk: Buffer) => {
      if (!reading) return
      bytes += chunk.length
      if (bytes > 2048) { stop(); refuse(413, 'too-large'); return }
      chunks.push(chunk)
    })
    request.once('end', () => {
      if (!reading) return
      stop()
      let idOfRun: string
      try {
        const body = JSON.parse(Buffer.concat(chunks, bytes).toString('utf8'))
        if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length !== 1 || !id(body.run)) return refuse(400)
        idOfRun = body.run
      } catch { return refuse(400) }
      try {
        const current = capture()
        if (!current || current.home !== seat.home || current.epoch !== seat.epoch) return refuse(409, 'stale')
        if (!current.state) return refuse(503, 'unavailable')
        const run = current.state.run
        if (!run || run.id !== idOfRun) return refuse(404, 'not-found')
        const preview = project(run)
        if (!preview) return refuse(503, 'unavailable')
        const result = JSON.stringify({ ok: true, home: current.home, run: preview })
        if (result.includes(token)) return refuse(503, 'unavailable')
        if (Buffer.byteLength(result) > 1024 * 1024) return refuse(413, 'too-large')
        return reply(200, result)
      } catch { return refuse(503, 'unavailable') }
    })
    return true
  }
}

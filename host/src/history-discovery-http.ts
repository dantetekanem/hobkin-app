import { timingSafeEqual } from 'node:crypto'
import { realpathSync, statSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { historyBadge } from 'hobkin/src/cli/history-metadata.mjs'
import { MAIN, type History } from './history.ts'
import { hobkinOfAgent } from '#shared/protocol/hobkins.ts'

interface Seat { home: string; dataRoot: string; epoch: string }

/** A fixed, read-only metadata projection of the veil's history. Never call history.open or generate titles. */
export function historyDiscoveryHttp(token: string, capture: () => Seat | null, history: Pick<History, 'list'>) {
  const expected = Buffer.from(`Bearer ${token}`)
  return (request: IncomingMessage, response: ServerResponse): boolean => {
    if (request.url !== '/history/list') return false
    const replyJson = (status: number, json: string) => {
      if (!response.destroyed && !response.writableEnded) response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', connection: 'close' }).end(json)
      return true
    }
    const reply = (status: number, body: object) => replyJson(status, JSON.stringify(body))
    const refuse = (status: number) => reply(status, { ok: false })
    const { localPort, remoteAddress } = request.socket
    if (request.headers.origin !== undefined || (remoteAddress !== '127.0.0.1' && remoteAddress !== '::ffff:127.0.0.1') || (request.headers.host !== `127.0.0.1:${localPort}` && request.headers.host !== `localhost:${localPort}`)) return refuse(403)
    if (request.method !== 'GET') return refuse(405)
    const actual = Buffer.from(request.headers.authorization ?? '')
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return refuse(401)
    void (async () => {
      try {
        const seat = capture()
        if (!seat) return refuse(503)
        if (request.headers['x-hobkin-home'] !== encodeURIComponent(seat.home) || request.headers['x-hobkin-data-root'] !== encodeURIComponent(seat.dataRoot)) return refuse(409)
        const root = realpathSync(seat.dataRoot)
        const stat = statSync(root)
        if (!stat.isDirectory()) return refuse(503)
        const { conversations } = await history.list(true)
        const fresh = capture()
        if (!fresh || fresh.home !== seat.home || fresh.dataRoot !== seat.dataRoot || fresh.epoch !== seat.epoch) return refuse(409)
        if (realpathSync(fresh.dataRoot) !== root) return refuse(409)
        const after = statSync(root)
        if (stat.dev !== after.dev || stat.ino !== after.ino) return refuse(409)
        const rows = conversations.map(({ source, id, title, at, messages, current, cut }) => ({ source, id, title, badge: historyBadge[source], at, messages, current, cut }))
        if (new Set(rows.map(row => row.id)).size !== rows.length || rows.some(row => !Object.hasOwn(historyBadge, row.source) || !(row.source === 'main' ? MAIN.test(row.id) : hobkinOfAgent(row.id)) || !row.title.trim() || row.title.length > 256 || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(row.title) || !Number.isFinite(row.at) || !Number.isSafeInteger(row.messages) || row.messages < 0)) return refuse(503)
        const json = JSON.stringify({ ok: true, home: seat.home, conversations: rows })
        if (json.includes(token) || Buffer.byteLength(json) > 1024 * 1024) return refuse(503)
        return replyJson(200, json)
      } catch { return refuse(503) }
    })()
    return true
  }
}

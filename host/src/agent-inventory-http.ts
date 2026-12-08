import { timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { isHobkinTurn } from '#shared/protocol/hobkins.ts'
import type { WireSnapshot } from '#shared/protocol/snapshot.ts'

const idPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
const controls = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u
type InventorySnapshot = Pick<WireSnapshot, 'connection' | 'busy' | 'runs' | 'hobkins'>

interface AgentRow {
  kind: 'main' | 'durable' | 'job'
  id: string
  name: string
  state: 'working' | 'waiting' | 'running' | 'idle' | 'unknown'
}

function inventory(snapshot: InventorySnapshot): AgentRow[] {
  if (snapshot.connection !== 'connected' || !Array.isArray(snapshot.runs) || !Array.isArray(snapshot.hobkins)) throw Error('unavailable snapshot')
  const rows: AgentRow[] = [{ kind: 'main', id: 'main:main', name: 'the main hobkin', state: typeof snapshot.busy !== 'boolean' ? 'unknown' : snapshot.busy ? 'working' : 'waiting' }]
  const add = (kind: 'job' | 'durable', id: string, title: string, state: AgentRow['state']) => {
    if (typeof id !== 'string' || !idPattern.test(id) || typeof title !== 'string' || !title.trim() || title.length > 256 || controls.test(title)) throw Error('invalid inventory row')
    rows.push({ kind, id: `${kind}:${id}`, name: title, state })
  }
  for (const hobkin of snapshot.hobkins) add('durable', hobkin.id, hobkin.title, hobkin.state === 'working' || hobkin.state === 'waiting' ? hobkin.state : 'unknown')
  // Same membership as agent.list and the dock. A durable conversation's run is not another agent.
  for (const run of snapshot.runs) {
    if ((run.state !== 'running' && run.state !== 'waiting') || run.kind === 'main' || typeof run.id !== 'string' || isHobkinTurn(run)) continue
    add('job', run.id, run.title, run.state === 'running' && run.idle === true ? 'idle' : run.state)
  }
  if (new Set(rows.map(row => row.id)).size !== rows.length) throw Error('duplicate inventory identity')
  return rows
}

/** A fixed read-only endpoint projecting only the live agent lists, never the general command plane. */
export function agentInventoryHttp(token: string, canonicalHome: () => string | null, source: () => InventorySnapshot | null) {
  const expected = Buffer.from(`Bearer ${token}`)
  return (request: IncomingMessage, response: ServerResponse): boolean => {
    if (request.url !== '/agents/list') return false
    const reply = (status: number, body: object) => {
      response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'connection': 'close' }).end(JSON.stringify(body))
      return true
    }
    const refuse = (status: number) => reply(status, { ok: false })
    const { localPort, remoteAddress } = request.socket
    if (request.headers.origin !== undefined || (remoteAddress !== '127.0.0.1' && remoteAddress !== '::ffff:127.0.0.1')
      || (request.headers.host !== `127.0.0.1:${localPort}` && request.headers.host !== `localhost:${localPort}`)) return refuse(403)
    if (request.method !== 'GET') return refuse(405)
    const actual = Buffer.from(request.headers.authorization ?? '')
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return refuse(401)
    try {
      const home = canonicalHome()
      if (!home || controls.test(home) || request.headers['x-hobkin-home'] !== encodeURIComponent(home)) return refuse(409)
      const snapshot = source()
      if (!snapshot) return refuse(503)
      const body = { ok: true, home, agents: inventory(snapshot) }
      if (JSON.stringify(body).includes(token)) return refuse(503)
      return reply(200, body)
    } catch { return refuse(503) }
  }
}

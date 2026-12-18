import { join } from 'node:path'
import { fileVersion } from 'hobkin/src/cli/file-version.mjs'
import { timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import * as workCommands from 'hobkin/src/cli/work/commands.mjs'
import { planWork, type Plan } from 'hobkin/src/cli/work/plan.mjs'
import { readMode, readProjects } from 'hobkin/src/cli/work/store.mjs'
import type { HobkinSnapshot } from 'hobkin/src/cli/application.mjs'
import { outsidePaused, queueInSight } from '#shared/protocol/work-queue.ts'
import { workFrom } from './work.ts'
import { wholeQueue } from './work-queue.ts'
import { itemsReader } from './work-items.ts'

export interface WorkInspectSeat {
  home: string
  dataRoot: string
  epoch: string
  app: object
}

// The runtime's same status reader as the application uses when publishing its Work snapshot.
const readStatus = (workCommands as unknown as {
  workStatus?: (root: string, outlook: Record<string, unknown>, options: { plan: typeof planWork }) => HobkinSnapshot['work']
}).workStatus
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024
const invalidText = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u

/** Named, read-only Work projections. The queue and status share one canonical plan made with the live director's outlook. */
export function workInspectHttp(token: string, capture: () => WorkInspectSeat | null) {
  const expected = Buffer.from(`Bearer ${token}`)
  return (request: IncomingMessage, response: ServerResponse): boolean => {
    const url = request.url ?? ''
    const queue = url === '/work/queue' || url.startsWith('/work/queue?')
    const workload = url === '/work/workload'
    const discovery = url === '/work/discovery'
    if (!queue && !workload && !discovery) return false
    const writeJson = (status: number, encoded: string) => {
      response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', connection: 'close' }).end(encoded)
      return true
    }
    const refuse = (status: number) => writeJson(status, '{"ok":false}')
    const { localPort, remoteAddress } = request.socket
    if (request.headers.origin !== undefined || (remoteAddress !== '127.0.0.1' && remoteAddress !== '::ffff:127.0.0.1')
      || (request.headers.host !== `127.0.0.1:${localPort}` && request.headers.host !== `localhost:${localPort}`)) return refuse(403)
    if (request.method !== 'GET') return refuse(405)
    const actual = Buffer.from(request.headers.authorization ?? '')
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return refuse(401)
    let project: string | null = null
    if (queue && url !== '/work/queue') {
      const match = /^\/work\/queue\?project=([^&#]+)$/.exec(url)
      if (!match || match[1]!.length > 768) return refuse(400)
      try { project = decodeURIComponent(match[1]!) } catch { return refuse(400) }
      if (!project || invalidText.test(project) || project.length > 256) return refuse(400)
    }
    try {
      const seat = capture()
      if (!seat) return refuse(503)
      if (request.headers['x-hobkin-home'] !== encodeURIComponent(seat.home)) return refuse(409)
      const requestedRoot = request.headers['x-hobkin-data-root']
      if (requestedRoot !== undefined && requestedRoot !== encodeURIComponent(seat.dataRoot)) return refuse(409)
      if (discovery) {
        const projectsFile=join(seat.dataRoot,'work','projects.jsonl')
        const version=fileVersion(projectsFile)
        const enabled=readMode(seat.dataRoot).enabled
        const projects=readProjects(seat.dataRoot).filter(row => ['proposed','skipped','dropped'].includes(typeof row.state==='string' ? row.state : '')).map(row => ({slug:row.slug,name:row.name ?? row.slug,path:row.path ?? null,remote:row.remote ?? null,state:row.state,level:row.level,summary:row.summary ?? null}))
        const after=capture()
        if (!after || after.home!==seat.home || after.epoch!==seat.epoch || after.dataRoot!==seat.dataRoot || after.app!==seat.app || fileVersion(projectsFile)!==version || readMode(seat.dataRoot).enabled!==enabled) return refuse(409)
        if(new Set(projects.map(row=>row.slug)).size!==projects.length) return refuse(503)
        const body={ok:true,home:seat.home,epoch:seat.epoch,enabled,projects}
        const encoded=JSON.stringify(body)
        if(Buffer.byteLength(encoded)>MAX_RESPONSE_BYTES) return refuse(413)
        if(encoded.includes(token)) return refuse(503)
        return writeJson(200,encoded)
      }
      const director = (seat.app as { director?: { outlook?: () => Record<string, unknown> } }).director
      // Never plan with fictitious idle workers in place of the active owner.
      if (!director?.outlook || !readStatus) return refuse(503)
      const before = JSON.stringify(readMode(seat.dataRoot))
      const outlook = director.outlook()
      let plan: Plan | undefined
      const status = readStatus(seat.dataRoot, outlook, { plan: (root, options) => (plan = planWork(root, options)) })
      const state = workFrom({ work: status, waiting: null })
      if (!state || !plan) return refuse(503)
      const envelope = { ok: true, home: seat.home, epoch: seat.epoch, enabled: state.enabled }
      let body: object
      if (queue) {
        const projects = state.projects.map(({ slug, name, paused }) => ({ slug, name, paused }))
        if (new Set(projects.map(row => row.slug)).size !== projects.length) return refuse(503)
        if (project !== null && !projects.some(row => row.slug === project)) return refuse(404)
        const paused = new Set(projects.filter(row => row.paused).map(row => row.slug))
        const seenKeys = new Set<string>()
        for (const entry of plan.entries) {
          if (seenKeys.has(entry.key)) return refuse(503)
          seenKeys.add(entry.key)
        }
        const entries = project === null ? plan.entries : plan.entries.filter(entry => (entry.slug ?? null) === project)
        const whole = wholeQueue(project === null ? plan : { ...plan, entries }, itemsReader(() => seat.dataRoot))
        const rows = whole.rows.map(row => ({
          ...row, paused: row.slug !== null && paused.has(row.slug),
          actions: row.skipped ? ['back'] : ['now', 'run', 'skip'],
        }))
        // Preview exactly what the page can see in status, not the uncapped rows available in the sheet and CLI.
        const active = outsidePaused(state.queue.filter(row => project === null || row.slug === project), paused).rows
        const previewKeys = queueInSight(active, false).rows.map(({ key }) => key)
        body = { ...envelope, project, rows, queued: whole.queued, previewKeys, projects, response: null }
      } else {
        const { workload, dailyTokens, tokensToday, agents, agentsAllowed, agentsHeld, maxAgents, held, holding, forecast, outlook, allowance } = state
        body = { ...envelope, ...(requestedRoot !== undefined && { dataRoot: seat.dataRoot }), workload, dailyTokens, tokensToday, agents, agentsAllowed, agentsHeld, maxAgents, held, holding, forecast, outlook, allowance }
      }
      // A mode changed by another process or a replaced seat is stale, not an empty queue or a new allowance proposal.
      const after = capture()
      if (!after || after.home !== seat.home || after.epoch !== seat.epoch || after.dataRoot !== seat.dataRoot || after.app !== seat.app
        || before !== JSON.stringify(readMode(seat.dataRoot))) return refuse(409)
      const encoded = JSON.stringify(body)
      if (Buffer.byteLength(encoded) > MAX_RESPONSE_BYTES) return refuse(413)
      if (encoded.includes(token)) return refuse(503)
      return writeJson(200, encoded)
    } catch { return refuse(503) }
  }
}

import { timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'

export interface CommandArgDescription {
  name: string
  kind: 'string' | 'number' | 'integer' | 'boolean' | 'array' | 'object' | 'enum'
  required: boolean
  description?: string
  values?: readonly string[]
}

export interface InventoryDetail {
  id: string
  paused: boolean
  external: boolean
  declaredScreens: readonly string[]
  commands: readonly { id: string; runs: 'host' | 'view'; available: boolean | null; args?: readonly CommandArgDescription[] }[]
  workflowFolder: boolean
}

interface InventorySource {
  catalog: readonly { id: string; name: string; running: boolean }[]
  reviewedScreens: readonly { id: string; integration: string }[]
  details: readonly InventoryDetail[]
  epoch: string
  browserGuidance?: 'native' | 'default' | 'unknown'
  workflowRows?: readonly unknown[]
}

const idPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
const workflowName = /^[a-z0-9][a-z0-9._-]{0,79}$/
const integrationId = /^[a-z][a-z0-9-]{0,31}$/
const controls = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u
const words = (value: unknown): value is string => typeof value === 'string' && !!value.length && value.length <= 256 && !controls.test(value)
const validId = (value: unknown): value is string => typeof value === 'string' && idPattern.test(value)
const check = (valid: boolean) => { if (!valid) throw Error('invalid inventory') }
const unique = (values: readonly string[]) => new Set(values).size === values.length

function availableWorkflows(id: string, availableFolder: boolean, rows: readonly unknown[] | undefined) {
  if (!availableFolder) return []
  if (!rows) return null
  const prefix = `${id}/`
  const available = rows.flatMap(row => {
    if (!row || typeof row !== 'object') return []
    const workflow = row as { id?: unknown; integration?: unknown; enabled?: unknown }
    return workflow.integration === id && workflow.enabled === true && typeof workflow.id === 'string' && workflow.id.startsWith(prefix) && workflowName.test(workflow.id.slice(prefix.length)) ? [workflow.id] : []
  })
  check(unique(available))
  return available
}

/** Only the live desktop catalog, without the general command plane or integration window contents. */
export function integrationInventoryHttp(token: string, canonicalHome: () => string | null, source: () => InventorySource | null) {
  const expected = Buffer.from(`Bearer ${token}`)
  return (request: IncomingMessage, response: ServerResponse): boolean => {
    const list = request.url === '/integrations/list'
    const match = /^\/integrations\/(?:show|capabilities)\/([a-z][a-z0-9-]{0,31})$/.exec(request.url ?? '')
    if (!list && !match) return false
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
      const inventory = source()
      if (!inventory) return refuse(503)
      check(words(inventory.epoch))
      const details = new Map(inventory.details.map(detail => [detail.id, detail]))
      check(details.size === inventory.details.length && details.size === inventory.catalog.length)
      const integrations = inventory.catalog.map(({ id, name, running }) => {
        const detail = details.get(id)
        if (!detail) throw Error('invalid inventory')
        const screens = running ? inventory.reviewedScreens.filter(screen => screen.integration === id).map(screen => screen.id) : []
        check(typeof id === 'string' && integrationId.test(id) && words(name) && typeof running === 'boolean' && screens.every(validId) && unique(screens) && typeof detail.paused === 'boolean')
        return { id, name, running, screens, state: running ? 'running' : detail.paused ? 'paused' : 'unavailable' }
      })
      if (new Set(integrations.map(item => item.id)).size !== integrations.length) return refuse(503)
      const envelope = { ok: true, home, epoch: inventory.epoch }
      let body: object
      if (list) body = { ...envelope, integrations,
        ...(inventory.browserGuidance === 'native' || inventory.browserGuidance === 'default' ? { browserGuidance: inventory.browserGuidance } : {}) }
      else {
        const row = integrations.find(item => item.id === match?.[1])
        if (!row) return refuse(404)
        const detail = details.get(row.id)!
        check(typeof detail.external === 'boolean' && typeof detail.workflowFolder === 'boolean' && detail.declaredScreens.every(validId) && unique(detail.declaredScreens))
        check(row.screens.every(id => detail.declaredScreens.includes(id)))
        const argKinds = new Set(['string', 'number', 'integer', 'boolean', 'array', 'object', 'enum'])
        const commands = detail.commands.map(({ id, runs, available, args }) => {
          check(validId(id) && id.startsWith(`${row.id}.`) && (runs === 'host' || runs === 'view') && (available === null || typeof available === 'boolean'))
          let safeArgs: CommandArgDescription[] | undefined
          if (args !== undefined) {
            check(Array.isArray(args) && args.length <= 16)
            const seenNames = new Set<string>()
            safeArgs = args.map(arg => {
              check(Boolean(arg) && typeof arg === 'object' && !Array.isArray(arg))
              check(validId(arg.name) && !seenNames.has(arg.name) && argKinds.has(arg.kind) && typeof arg.required === 'boolean')
              seenNames.add(arg.name)
              if (arg.description !== undefined) check(words(arg.description))
              if (arg.values !== undefined) check(Array.isArray(arg.values) && arg.values.length > 0 && arg.values.length <= 16 && arg.values.every(words) && unique(arg.values))
              return {
                name: arg.name, kind: arg.kind, required: arg.required,
                ...(arg.description !== undefined ? { description: arg.description } : {}),
                ...(arg.values !== undefined ? { values: [...arg.values] } : {}),
              }
            })
          }
          return { id, runs, available: row.running ? available : false, ...(safeArgs?.length ? { args: safeArgs } : {}) }
        })
        check(unique(commands.map(command => command.id)))
        body = { ...envelope, integration: {
          ...row,
          installed: true,
          registered: row.running,
          external: detail.external,
          declaredScreens: [...detail.declaredScreens],
          commands,
          workflows: { declared: detail.workflowFolder, available: availableWorkflows(row.id, row.running && detail.workflowFolder, inventory.workflowRows) },
          // Dynamic window contributions cannot be attested by the host. Do not confuse absence of data with absence of a contribution.
          contributions: { menu: null, status: null, home: null, search: null },
        } }
      }
      if (JSON.stringify(body).includes(token)) return refuse(503)
      return reply(200, body)
    } catch { return refuse(503) }
  }
}

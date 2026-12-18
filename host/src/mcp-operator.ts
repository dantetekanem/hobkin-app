import { operatorReadGeneration, type McpAdmittedTool, type McpObservationFreshness, type McpObservedState, type McpOperatorCheckResult, type McpOperatorObservation } from './integrations.ts'

export interface McpOperatorSeat { home: string; root: string; epoch: string }
export type McpOperatorRequest =
  | { action: 'list' | 'refresh' }
  | { action: 'show' | 'check' | 'login-help'; name: string }
  | { action: 'enable' | 'disable' | 'remove'; name: string; generation?: string; preview?: boolean }
export type McpOperatorCode = 'invalid' | 'forbidden' | 'unauthorized' | 'unavailable' | 'stale' | 'not-found' | 'cancelled' | 'busy' | 'unconfirmed'
export interface McpOperatorServer {
  name: string
  state: McpObservedState
  freshness: McpObservationFreshness
  source: 'pi-global'
  tools: McpAdmittedTool[] | null
  error?: string | null
  notices: string[]
}
export type McpOperatorResult =
  | { ok: true; home: string; servers: McpOperatorServer[]; notice: string; checkedAt: string | null; generation?: string; applied?: boolean }
  | { ok: false; code: McpOperatorCode; message: string }
const failures: Record<McpOperatorCode, string> = {
  invalid: 'Invalid MCP manager request.', forbidden: 'Local operator access only.', unauthorized: 'MCP manager authentication failed.',
  unavailable: 'Pi MCP configuration is not available.', stale: 'The selected home or its owner changed.',
  'not-found': 'No uniquely identifiable MCP server by that name.', cancelled: 'MCP manager request cancelled.', busy: 'MCP manager busy.', unconfirmed: 'MCP manager result could not be verified.',
}
export const mcpFailure = (code: McpOperatorCode, message = failures[code]): McpOperatorResult => ({ ok: false, code, message })
const safeGeneration = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v)
export function parseMcpOperatorRequest(value: unknown): McpOperatorRequest | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const { action, name, generation, preview } = value as Record<string, unknown>
  const keys = Object.keys(value)
  if ((action === 'list' || action === 'refresh') && keys.length === 1) return { action }
  const validName = typeof name === 'string' && /^(?!-)[A-Za-z0-9_-]{1,120}$/.test(name)
  if ((action === 'show' || action === 'check' || action === 'login-help') && keys.length === 2 && validName) return { action, name }
  if ((action === 'enable' || action === 'disable' || action === 'remove') && validName) {
    if (keys.some(k => !['action', 'name', 'generation', 'preview'].includes(k))) return null
    if (generation !== undefined && !safeGeneration(generation)) return null
    if (preview !== undefined && typeof preview !== 'boolean') return null
    if (preview && generation !== undefined) return null
    return { action, name, ...(generation !== undefined ? { generation } : {}), ...(preview !== undefined ? { preview } : {}) }
  }
  return null
}

export interface McpOperatorMutate {
  generation: (name: string) => Promise<string | null>
  confirm: (prompt: string, signal: AbortSignal) => Promise<boolean>
  apply: (action: 'enable' | 'disable' | 'remove', name: string, generation: string) => Promise<{ ok: true; server: McpOperatorObservation | null; omitted: boolean } | { ok: false; code: 'stale' | 'unconfirmed' }>
}

export class McpOperator {
  private readonly options: {
    capture: () => McpOperatorSeat | null
    read: () => Promise<{ servers: McpOperatorObservation[]; omitted: boolean }>
    check?: (name: string, signal: AbortSignal) => Promise<McpOperatorCheckResult | null>
    mutate?: McpOperatorMutate
  }
  constructor(options: McpOperator['options']) { this.options = options }

  async run(request: McpOperatorRequest, admitted: McpOperatorSeat, signal: AbortSignal): Promise<McpOperatorResult> {
    const sameSeat = () => {
      const now = this.options.capture()
      return now?.home === admitted.home && now.root === admitted.root && now.epoch === admitted.epoch
    }
    try {
      if (signal.aborted) return mcpFailure('cancelled')
      if (!sameSeat()) return mcpFailure('stale')
      if (request.action === 'check') {
        if (!this.options.check) return mcpFailure('unavailable')
        let checked: McpOperatorCheckResult | null
        try { checked = await this.options.check(request.name, signal) }
        catch (err) {
          const code = (err as { code?: string })?.code
          if (code === 'ABORTED' || signal.aborted) return mcpFailure('cancelled')
          if (code === 'STALE') return mcpFailure('stale')
          return mcpFailure('unavailable')
        }
        if (signal.aborted) return mcpFailure('cancelled')
        if (!sameSeat()) return mcpFailure('stale')
        if (!checked) return mcpFailure('not-found')
        const { server, omitted } = checked
        return {
          ok: true, home: admitted.home,
          servers: [{ name: server.name, state: server.state, freshness: server.freshness, source: 'pi-global', tools: server.tools, error: server.error, notices: ['Fresh connection check completed; no login started.', ...(omitted ? ['Some configuration entries could not be identified.'] : [])] }],
          notice: omitted ? 'Fresh connection check completed; no login started. Some configuration entries could not be identified.' : 'Fresh connection check completed; no login started.',
          checkedAt: server.checkedAt,
        }
      }
      const observed = await this.options.read()
      if (signal.aborted) return mcpFailure('cancelled')
      if (!sameSeat()) return mcpFailure('stale')
      const rows = 'name' in request ? observed.servers.filter(row => row.name === request.name) : observed.servers
      if ('name' in request && rows.length !== 1) return mcpFailure('not-found')
      if (request.action === 'enable' || request.action === 'disable' || request.action === 'remove') {
        if (!this.options.mutate) return mcpFailure('unavailable', 'Pi’s current writer cannot verify exact concurrent changes. Use Pi’s own MCP manager and refresh here.')
        const attached = operatorReadGeneration(observed, request.name)
        const gen = attached !== undefined ? attached : await this.options.mutate.generation(request.name)
        if (!gen) return mcpFailure('stale')
        if (request.preview) {
          return {
            ok: true, home: admitted.home, generation: gen, applied: false,
            servers: rows.map(({ name, state, freshness }) => ({ name, state, freshness, source: 'pi-global', tools: null, notices: ['Tool and routine impact not inspected.', ...(observed.omitted ? ['Some configuration entries could not be identified.'] : [])] })),
            notice: 'Configuration read only; no connections made.',
            checkedAt: rows.map(row => row.checkedAt ?? '').sort().at(-1) || null,
          }
        }
        if (request.generation && request.generation !== gen) return mcpFailure('stale')
        const pinned = request.generation ?? gen
        const verb = request.action === 'remove' ? 'Remove' : request.action === 'enable' ? 'Enable' : 'Disable'
        const approved = await this.options.mutate.confirm(`${verb} Pi MCP server "${request.name}" (generation ${pinned.slice(0, 12)})? Sibling servers will be preserved.`, signal)
        if (signal.aborted) return mcpFailure('cancelled')
        if (!approved) return mcpFailure('cancelled')
        if (!sameSeat()) return mcpFailure('stale')
        const applied = await this.options.mutate.apply(request.action, request.name, pinned)
        if (!applied.ok) return mcpFailure(applied.code)
        const notice = `Pi MCP server ${request.action} verified by re-reading configuration.`
        return {
          ok: true, home: admitted.home, applied: true, generation: pinned,
          servers: applied.server ? [{ name: applied.server.name, state: applied.server.state, freshness: applied.server.freshness, source: 'pi-global', tools: null, notices: ['Tool and routine impact not inspected.', ...(applied.omitted ? ['Some configuration entries could not be identified.'] : [])] }] : [],
          notice,
          checkedAt: null,
        }
      }
      const notice = request.action === 'login-help'
        ? 'Use Pi’s own MCP login flow in a terminal, then refresh here. No login was started.'
        : 'Configuration read only; no connections made.'
      return {
        ok: true, home: admitted.home,
        servers: rows.map(({ name, state, freshness }) => ({ name, state, freshness, source: 'pi-global', tools: null, notices: ['Tool and routine impact not inspected.', ...(observed.omitted ? ['Some configuration entries could not be identified.'] : [])] })),
        notice: observed.omitted && rows.length === 0 ? `${notice} Some configuration entries could not be identified.` : notice,
        checkedAt: rows.map(row => row.checkedAt ?? '').sort().at(-1) || null,
      }
    } catch { return mcpFailure('unavailable') }
  }
}

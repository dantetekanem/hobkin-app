import type { McpObservationFreshness, McpObservedState, McpOperatorObservation } from './integrations.ts'

export interface McpOperatorSeat { home: string; root: string; epoch: string }
export type McpOperatorRequest = { action: 'list' | 'refresh' } | { action: 'show' | 'enable' | 'disable' | 'remove' | 'login-help'; name: string }
export type McpOperatorCode = 'invalid' | 'forbidden' | 'unauthorized' | 'unavailable' | 'stale' | 'not-found' | 'cancelled' | 'busy' | 'unconfirmed'
export interface McpOperatorServer {
  name: string
  state: McpObservedState
  freshness: McpObservationFreshness
  source: 'pi-global'
  tools: null
  notices: string[]
}
export type McpOperatorResult = { ok: true; home: string; servers: McpOperatorServer[]; notice: string; checkedAt: string | null } | { ok: false; code: McpOperatorCode; message: string }
const failures: Record<McpOperatorCode, string> = {
  invalid: 'Invalid MCP manager request.', forbidden: 'Local operator access only.', unauthorized: 'MCP manager authentication failed.',
  unavailable: 'Pi MCP configuration is not available.', stale: 'The selected home or its owner changed.',
  'not-found': 'No uniquely identifiable MCP server by that name.', cancelled: 'MCP manager request cancelled.', busy: 'MCP manager busy.', unconfirmed: 'MCP manager result could not be verified.',
}
export const mcpFailure = (code: McpOperatorCode, message = failures[code]): McpOperatorResult => ({ ok: false, code, message })
export function parseMcpOperatorRequest(value: unknown): McpOperatorRequest | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const { action, name } = value as Record<string, unknown>
  const keys = Object.keys(value)
  if ((action === 'list' || action === 'refresh') && keys.length === 1) return { action }
  if ((action === 'show' || action === 'enable' || action === 'disable' || action === 'remove' || action === 'login-help') && keys.length === 2 && typeof name === 'string' && /^(?!-)[A-Za-z0-9_-]{1,120}$/.test(name)) return { action, name }
  return null
}

export class McpOperator {
  private readonly options: {
    capture: () => McpOperatorSeat | null
    read: () => Promise<{ servers: McpOperatorObservation[]; omitted: boolean }>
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
      const observed = await this.options.read()
      if (signal.aborted) return mcpFailure('cancelled')
      if (!sameSeat()) return mcpFailure('stale')
      const rows = 'name' in request ? observed.servers.filter(row => row.name === request.name) : observed.servers
      if ('name' in request && rows.length !== 1) return mcpFailure('not-found')
      // Pi's writer reopens the path by name and uses writeFileSync without an identity/atomic compare-and-set.
      // It cannot safely guarantee that the entry approved in a native prompt is the one that gets changed.
      if (request.action === 'enable' || request.action === 'disable' || request.action === 'remove') return mcpFailure('unavailable', 'Pi’s current writer cannot verify exact concurrent changes. Use Pi’s own MCP manager and refresh here.')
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
